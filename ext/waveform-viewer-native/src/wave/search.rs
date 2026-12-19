//! Offline oscilloscope-style trigger search over chunked `.wfm` ranges.

use super::WaveFile;
use super::measure;

const MAX_TRIGGERS: usize = 500;
const MAX_SCAN_SAMPLES: usize = 2_000_000;
const CONDITION_FIELDS: usize = 10;
const LEGACY_CONDITION_FIELDS: usize = 6;

#[derive(Clone, Copy, Debug)]
struct SimpleCondition {
    channel: usize,
    mode: u8,
    op1: u8,
    value1: f32,
    tolerance1: f32,
    op2: u8,
    value2: f32,
    tolerance2: f32,
}

#[derive(Clone, Copy, Debug)]
enum AdvancedKind {
    PulseWidth {
        threshold: f32,
        width: f64,
        comparator: u8,
        low_polarity: bool,
    },
    Glitch {
        threshold: f32,
        width: f64,
        low_polarity: bool,
    },
    Runt {
        low: f32,
        high: f32,
        negative: bool,
    },
    Dropout {
        threshold: f32,
        timeout: f64,
    },
    Window {
        low: f32,
        high: f32,
        outside: bool,
    },
    SlewRate {
        low: f32,
        high: f32,
        limit: f64,
        comparator: u8,
        falling: bool,
    },
}

#[derive(Clone, Copy, Debug)]
struct AdvancedCondition {
    channel: usize,
    kind: AdvancedKind,
}

#[derive(Clone, Copy, Debug)]
enum ParsedCondition {
    Simple(SimpleCondition),
    Advanced(AdvancedCondition),
}

fn tolerance(value: f32) -> f32 {
    1e-3 * value.abs().max(1.0)
}

fn duration_tolerance(value: f64) -> f64 {
    1e-3 * value.abs().max(1e-6)
}

fn clause_matches(op: u8, value: f32, tol: f32, sample: f32) -> bool {
    if !sample.is_finite() {
        return false;
    }
    match op {
        0 => sample > value,
        1 => sample < value,
        2 => (sample - value).abs() <= tol,
        _ => false,
    }
}

fn compare_value(op: u8, value: f64, reference: f64, tol: f64) -> bool {
    if !value.is_finite() || !reference.is_finite() {
        return false;
    }
    match op {
        0 => value > reference,
        1 => value < reference,
        2 => (value - reference).abs() <= tol,
        _ => false,
    }
}

fn condition_matches(condition: &SimpleCondition, previous: Option<f32>, current: f32) -> bool {
    if !current.is_finite() {
        return false;
    }
    match condition.mode {
        0 => clause_matches(condition.op1, condition.value1, condition.tolerance1, current),
        1 => previous.is_some_and(|prior| {
            clause_matches(condition.op1, condition.value1, condition.tolerance1, prior)
                && clause_matches(condition.op2, condition.value2, condition.tolerance2, current)
        }),
        _ => false,
    }
}

fn single_trigger_time(
    condition: &SimpleCondition,
    previous: Option<(f64, f32)>,
    current: f32,
    time: f64,
) -> f64 {
    let (op, value) = if condition.mode == 1 {
        (condition.op2, condition.value2)
    } else {
        (condition.op1, condition.value1)
    };
    if op == 2 {
        return time;
    }
    if let Some((previous_time, prior)) = previous {
        if prior.is_finite()
            && current.is_finite()
            && ((prior <= value && current > value) || (prior >= value && current < value))
        {
            return measure::crossing_time(previous_time, prior, time, current, value);
        }
    }
    time
}

fn parse_condition(record: &[f64]) -> Option<ParsedCondition> {
    if !record.iter().all(|value| value.is_finite()) {
        return None;
    }
    let channel = record[0] as usize;
    let mode = if record[1].is_finite() {
        record[1].round().clamp(0.0, 7.0) as u8
    } else {
        0
    };
    let op1 = record[2].round().clamp(0.0, 2.0) as u8;
    let value1 = record[3] as f32;
    let op2 = record[4].round().clamp(0.0, 2.0) as u8;
    let value2 = record[5] as f32;
    let aux1 = record.get(6).copied().unwrap_or(0.0);
    match mode {
        0 | 1 => Some(ParsedCondition::Simple(SimpleCondition {
            channel,
            mode,
            op1,
            value1,
            tolerance1: tolerance(value1),
            op2,
            value2,
            tolerance2: tolerance(value2),
        })),
        2 => Some(ParsedCondition::Advanced(AdvancedCondition {
            channel,
            kind: AdvancedKind::PulseWidth {
                threshold: value1,
                width: value2.abs() as f64,
                comparator: op1,
                low_polarity: op2 == 1,
            },
        })),
        3 => Some(ParsedCondition::Advanced(AdvancedCondition {
            channel,
            kind: AdvancedKind::Glitch {
                threshold: value1,
                width: value2.abs() as f64,
                low_polarity: op2 == 1,
            },
        })),
        4 => {
            let low = value1.min(value2);
            let high = value1.max(value2);
            if !(high > low) {
                return None;
            }
            Some(ParsedCondition::Advanced(AdvancedCondition {
                channel,
                kind: AdvancedKind::Runt {
                    low,
                    high,
                    negative: op2 == 1,
                },
            }))
        }
        5 => {
            let timeout = value2.abs() as f64;
            if !(timeout > 0.0) {
                return None;
            }
            Some(ParsedCondition::Advanced(AdvancedCondition {
                channel,
                kind: AdvancedKind::Dropout {
                    threshold: value1,
                    timeout,
                },
            }))
        }
        6 => {
            let low = value1.min(value2);
            let high = value1.max(value2);
            Some(ParsedCondition::Advanced(AdvancedCondition {
                channel,
                kind: AdvancedKind::Window {
                    low,
                    high,
                    outside: op2 == 1,
                },
            }))
        }
        7 => {
            let low = value1.min(value2);
            let high = value1.max(value2);
            if !(high > low) {
                return None;
            }
            Some(ParsedCondition::Advanced(AdvancedCondition {
                channel,
                kind: AdvancedKind::SlewRate {
                    low,
                    high,
                    limit: aux1.abs(),
                    comparator: op1,
                    falling: op2 == 1,
                },
            }))
        }
        _ => None,
    }
}

fn scan_samples(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
    stride: usize,
    mut visit: impl FnMut(Option<(f64, f32)>, f64, f32) -> bool,
) -> Result<(), String> {
    let chunk_rows = wave.header.chunk_rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let mut previous: Option<(f64, f32)> = None;
    let mut pos = start;
    while pos < end {
        let ci = pos / chunk_rows;
        let chunk_start = ci * chunk_rows;
        let Some(chunk) = wave.chunks.get(ci).copied() else {
            break;
        };
        let stop = end.min(chunk_start + chunk.rows as usize);
        if stop <= pos {
            break;
        }
        let local_start = pos - chunk_start;
        let local_end = stop - chunk_start;
        let times = wave.time_values(ci, local_start, local_end)?;
        let values = wave.channel_values(ci, channel, local_start, local_end)?;
        let available = times.len().min(values.len());
        let mut index = 0usize;
        while index < available {
            let time = times[index];
            let value = values[index];
            if !time.is_finite() || !value.is_finite() {
                previous = None;
            } else if !visit(previous, time, value) {
                return Ok(());
            } else {
                previous = Some((time, value));
            }
            index += stride;
        }
        pos = stop;
    }
    Ok(())
}

#[derive(Clone, Copy, Debug)]
struct Crossing {
    time: f64,
    rising: bool,
}

fn collect_crossings(
    wave: &mut WaveFile,
    channel: usize,
    threshold: f32,
    start: usize,
    end: usize,
    stride: usize,
) -> Result<Vec<Crossing>, String> {
    let mut crossings = Vec::new();
    scan_samples(wave, channel, start, end, stride, |previous, time, value| {
        if let Some((previous_time, prior)) = previous {
            if prior <= threshold && value > threshold {
                crossings.push(Crossing {
                    time: measure::crossing_time(previous_time, prior, time, value, threshold),
                    rising: true,
                });
            } else if prior >= threshold && value < threshold {
                crossings.push(Crossing {
                    time: measure::crossing_time(previous_time, prior, time, value, threshold),
                    rising: false,
                });
            }
        }
        true
    })?;
    Ok(crossings)
}

fn pulse_events(
    crossings: &[Crossing],
    low_polarity: bool,
    comparator: u8,
    width: f64,
) -> Vec<f64> {
    let mut events = Vec::new();
    let mut high_start: Option<f64> = None;
    let mut low_start: Option<f64> = None;
    let tol = duration_tolerance(width);
    for crossing in crossings {
        if crossing.rising {
            if let Some(start) = low_start.take() {
                let duration = crossing.time - start;
                if low_polarity && compare_value(comparator, duration, width, tol) {
                    events.push(crossing.time);
                    if events.len() >= MAX_TRIGGERS {
                        break;
                    }
                }
            }
            high_start = Some(crossing.time);
        } else {
            if let Some(start) = high_start.take() {
                let duration = crossing.time - start;
                if !low_polarity && compare_value(comparator, duration, width, tol) {
                    events.push(crossing.time);
                    if events.len() >= MAX_TRIGGERS {
                        break;
                    }
                }
            }
            low_start = Some(crossing.time);
        }
    }
    events
}

fn runt_events(
    wave: &mut WaveFile,
    channel: usize,
    low: f32,
    high: f32,
    negative: bool,
    start: usize,
    end: usize,
    stride: usize,
) -> Result<Vec<f64>, String> {
    let mut events = Vec::new();
    let mut armed = false;
    scan_samples(wave, channel, start, end, stride, |previous, time, value| {
        if !negative {
            if armed {
                if value >= high {
                    armed = false;
                } else if value <= low {
                    let at = previous
                        .map(|(prev_time, prev_value)| {
                            measure::crossing_time(prev_time, prev_value, time, value, low)
                        })
                        .unwrap_or(time);
                    events.push(at);
                    armed = false;
                    if events.len() >= MAX_TRIGGERS {
                        return false;
                    }
                }
            } else if value > low && value < high {
                armed = true;
            } else if value >= high {
                armed = false;
            }
        } else if armed {
            if value <= low {
                armed = false;
            } else if value >= high {
                let at = previous
                    .map(|(prev_time, prev_value)| {
                        measure::crossing_time(prev_time, prev_value, time, value, high)
                    })
                    .unwrap_or(time);
                events.push(at);
                armed = false;
                if events.len() >= MAX_TRIGGERS {
                    return false;
                }
            }
        } else if value < high && value > low {
            armed = true;
        } else if value <= low {
            armed = false;
        }
        true
    })?;
    Ok(events)
}

fn dropout_events(
    wave: &mut WaveFile,
    channel: usize,
    threshold: f32,
    timeout: f64,
    start: usize,
    end: usize,
    stride: usize,
) -> Result<Vec<f64>, String> {
    let crossings = collect_crossings(wave, channel, threshold, start, end, stride)?;
    let start_time = wave.time_at(start)?;
    let end_time = wave.time_at(end.saturating_sub(1))?;
    if !start_time.is_finite() || !end_time.is_finite() {
        return Ok(Vec::new());
    }
    let mut events = Vec::new();
    let mut last = start_time;
    for crossing in crossings {
        if crossing.time - last > timeout {
            let event_time = last + timeout;
            if event_time <= end_time {
                events.push(event_time);
                if events.len() >= MAX_TRIGGERS {
                    return Ok(events);
                }
            }
        }
        if crossing.time > last {
            last = crossing.time;
        }
    }
    if end_time - last > timeout {
        let event_time = last + timeout;
        if event_time <= end_time {
            events.push(event_time);
        }
    }
    Ok(events)
}

fn window_events(
    wave: &mut WaveFile,
    channel: usize,
    low: f32,
    high: f32,
    outside: bool,
    start: usize,
    end: usize,
    stride: usize,
) -> Result<Vec<f64>, String> {
    let mut events = Vec::new();
    let mut active = false;
    scan_samples(wave, channel, start, end, stride, |previous, time, value| {
        let inside = value >= low && value <= high;
        let matched = if outside { !inside } else { inside };
        if matched && !active {
            let mut at = time;
            if let Some((prev_time, prev_value)) = previous {
                let prev_inside = prev_value >= low && prev_value <= high;
                let prev_matched = if outside { !prev_inside } else { prev_inside };
                if !prev_matched {
                    if inside {
                        if prev_value < low {
                            at = measure::crossing_time(prev_time, prev_value, time, value, low);
                        } else if prev_value > high {
                            at = measure::crossing_time(prev_time, prev_value, time, value, high);
                        }
                    } else if prev_inside {
                        if value < low {
                            at = measure::crossing_time(prev_time, prev_value, time, value, low);
                        } else if value > high {
                            at = measure::crossing_time(prev_time, prev_value, time, value, high);
                        }
                    }
                }
            }
            events.push(at);
            if events.len() >= MAX_TRIGGERS {
                return false;
            }
        }
        active = matched;
        true
    })?;
    Ok(events)
}

fn slew_rate_events(
    wave: &mut WaveFile,
    channel: usize,
    low: f32,
    high: f32,
    limit: f64,
    comparator: u8,
    falling: bool,
    start: usize,
    end: usize,
    stride: usize,
) -> Result<Vec<f64>, String> {
    let mut points: Vec<(f64, u8)> = Vec::new();
    // 0 low rising, 1 low falling, 2 high rising, 3 high falling.
    for crossing in collect_crossings(wave, channel, low, start, end, stride)? {
        points.push((crossing.time, if crossing.rising { 0 } else { 1 }));
    }
    for crossing in collect_crossings(wave, channel, high, start, end, stride)? {
        points.push((crossing.time, if crossing.rising { 2 } else { 3 }));
    }
    points.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    let mut events = Vec::new();
    let delta = f64::from(high) - f64::from(low);
    let tol = duration_tolerance(limit);
    let mut start_time: Option<f64> = None;
    for (time, kind) in points {
        if !falling {
            match kind {
                0 => start_time = Some(time),
                1 => start_time = None,
                2 => {
                    if let Some(begin) = start_time.take() {
                        let dt = time - begin;
                        if dt > 0.0 {
                            let rate = delta / dt;
                            if compare_value(comparator, rate, limit, tol) {
                                events.push(time);
                                if events.len() >= MAX_TRIGGERS {
                                    break;
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        } else {
            match kind {
                3 => start_time = Some(time),
                2 => start_time = None,
                1 => {
                    if let Some(begin) = start_time.take() {
                        let dt = time - begin;
                        if dt > 0.0 {
                            let rate = delta / dt;
                            if compare_value(comparator, rate, limit, tol) {
                                events.push(time);
                                if events.len() >= MAX_TRIGGERS {
                                    break;
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
    Ok(events)
}

fn advanced_events(
    wave: &mut WaveFile,
    condition: &AdvancedCondition,
    start: usize,
    end: usize,
    stride: usize,
) -> Result<Vec<f64>, String> {
    match condition.kind {
        AdvancedKind::PulseWidth {
            threshold,
            width,
            comparator,
            low_polarity,
        } => {
            let crossings = collect_crossings(wave, condition.channel, threshold, start, end, stride)?;
            Ok(pulse_events(&crossings, low_polarity, comparator, width))
        }
        AdvancedKind::Glitch {
            threshold,
            width,
            low_polarity,
        } => {
            let crossings = collect_crossings(wave, condition.channel, threshold, start, end, stride)?;
            Ok(pulse_events(&crossings, low_polarity, 1, width))
        }
        AdvancedKind::Runt {
            low,
            high,
            negative,
        } => runt_events(wave, condition.channel, low, high, negative, start, end, stride),
        AdvancedKind::Dropout {
            threshold,
            timeout,
        } => dropout_events(wave, condition.channel, threshold, timeout, start, end, stride),
        AdvancedKind::Window {
            low,
            high,
            outside,
        } => window_events(wave, condition.channel, low, high, outside, start, end, stride),
        AdvancedKind::SlewRate {
            low,
            high,
            limit,
            comparator,
            falling,
        } => slew_rate_events(
            wave,
            condition.channel,
            low,
            high,
            limit,
            comparator,
            falling,
            start,
            end,
            stride,
        ),
    }
}

fn simple_condition_events(
    wave: &mut WaveFile,
    condition: &SimpleCondition,
    start: usize,
    end: usize,
    stride: usize,
) -> Result<Vec<f64>, String> {
    let mut events = Vec::new();
    let mut active = false;
    scan_samples(wave, condition.channel, start, end, stride, |previous, time, value| {
        let matched = condition_matches(condition, previous.map(|(_, v)| v), value);
        if matched && !active {
            events.push(single_trigger_time(condition, previous, value, time));
            if events.len() >= MAX_TRIGGERS {
                return false;
            }
        }
        active = matched;
        true
    })?;
    Ok(events)
}

fn simple_scan_all(
    wave: &mut WaveFile,
    conditions: &[SimpleCondition],
    logic: u8,
    start: usize,
    end: usize,
    stride: usize,
) -> Result<(Vec<f64>, bool), String> {
    let mut events = Vec::new();
    let chunk_rows = wave.header.chunk_rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let mut truncated = stride > 1;
    let mut previous_values: Vec<Option<f32>> = vec![None; conditions.len()];
    let mut previous_combined = false;
    let mut previous_time = 0.0f64;
    let mut pos = start;
    'outer: while pos < end {
        let ci = pos / chunk_rows;
        let chunk_start = ci * chunk_rows;
        let Some(chunk) = wave.chunks.get(ci).copied() else {
            break;
        };
        let stop = end.min(chunk_start + chunk.rows as usize);
        if stop <= pos {
            break;
        }
        let local_start = pos - chunk_start;
        let local_end = stop - chunk_start;
        let times = wave.time_values(ci, local_start, local_end)?;
        let mut channels: Vec<Vec<f32>> = Vec::with_capacity(conditions.len());
        let mut available = times.len();
        for condition in conditions {
            let values = wave.channel_values(ci, condition.channel, local_start, local_end)?;
            available = available.min(values.len());
            channels.push(values);
        }
        let mut index = 0usize;
        while index < available {
            let time = times[index];
            if !time.is_finite() {
                for slot in &mut previous_values {
                    *slot = None;
                }
                previous_combined = false;
                index += stride;
                continue;
            }
            let mut all_match = true;
            let mut any_match = false;
            let mut first_prior: Option<(f64, f32)> = None;
            let first_value = channels[0][index];
            if previous_values[0].is_some() {
                first_prior = Some((previous_time, previous_values[0].unwrap()));
            }
            for (condition_index, condition) in conditions.iter().enumerate() {
                let current = channels[condition_index][index];
                let matched = condition_matches(condition, previous_values[condition_index], current);
                all_match &= matched;
                any_match |= matched;
                previous_values[condition_index] = if current.is_finite() {
                    Some(current)
                } else {
                    None
                };
            }
            let combined = if logic == 0 { all_match } else { any_match };
            if combined && !previous_combined {
                if events.len() >= MAX_TRIGGERS {
                    truncated = true;
                    break 'outer;
                }
                let event_time = if conditions.len() == 1 {
                    single_trigger_time(&conditions[0], first_prior, first_value, time)
                } else {
                    time
                };
                events.push(event_time);
            }
            previous_combined = combined;
            previous_time = time;
            index += stride;
        }
        pos = stop;
    }
    Ok((events, truncated))
}

fn simple_true_at(wave: &mut WaveFile, condition: &SimpleCondition, time: f64, step: f64) -> bool {
    let current = wave.sample(condition.channel as f64, time) as f32;
    match condition.mode {
        0 => clause_matches(condition.op1, condition.value1, condition.tolerance1, current),
        1 => {
            let before = wave.sample(
                condition.channel as f64,
                (time - step.max(1e-9) * 2.0).max(0.0),
            ) as f32;
            clause_matches(condition.op1, condition.value1, condition.tolerance1, before)
                && clause_matches(condition.op2, condition.value2, condition.tolerance2, current)
        }
        _ => false,
    }
}

fn dedupe_sorted(events: &mut Vec<f64>, tolerance: f64) {
    events.sort_by(|a, b| a.total_cmp(b));
    events.dedup_by(|a, b| (*a - *b).abs() <= tolerance);
}

/// Search `[start, end)` for samples matching a trigger expression.
///
/// `conditions` is a flat list of records. The extended form has 10 values:
/// `[channel, mode, op1, value1, op2, value2, aux1, aux2, aux3, aux4]`.
/// The legacy 6-value form `[channel, mode, op1, value1, op2, value2]` is
/// also accepted and only uses level/transition modes.
///
/// Modes:
/// 0 level (current sample satisfies op1/value1),
/// 1 transition (previous satisfies op1/value1, current satisfies op2/value2),
/// 2 pulse width (threshold value1, width µs value2, polarity op2: 0 high / 1 low),
/// 3 glitch (narrower than value2 µs, threshold value1, polarity op2),
/// 4 runt (low value1, high value2, polarity op2: 0 positive / 1 negative),
/// 5 dropout (threshold value1, timeout µs value2),
/// 6 window (low value1, high value2, op2: 0 inside / 1 outside),
/// 7 slew rate (low value1, high value2, limit V/µs aux1, direction op2:
/// 0 rising / 1 falling).
/// `op` is 0 for `>`, 1 for `<`, 2 for `=`.
///
/// `logic` is 0 (all conditions / AND) or 1 (any condition / OR).
/// Returns `[truncated, time_us, time_us, ...]`.
pub(super) fn trigger_search(
    wave: &mut WaveFile,
    conditions_raw: &[f64],
    logic: u8,
    start: usize,
    end: usize,
) -> Result<Vec<f64>, String> {
    let mut out = vec![0.0];
    if conditions_raw.is_empty() {
        return Ok(out);
    }
    let width = if conditions_raw.len() % CONDITION_FIELDS == 0 {
        CONDITION_FIELDS
    } else if conditions_raw.len() % LEGACY_CONDITION_FIELDS == 0 {
        LEGACY_CONDITION_FIELDS
    } else {
        return Ok(out);
    };
    if end <= start {
        return Ok(out);
    }
    let mut parsed = Vec::with_capacity(conditions_raw.len() / width);
    for record in conditions_raw.chunks_exact(width) {
        let Some(condition) = parse_condition(record) else {
            return Ok(out);
        };
        let channel = match condition {
            ParsedCondition::Simple(simple) => simple.channel,
            ParsedCondition::Advanced(advanced) => advanced.channel,
        };
        if !wave.valid_channel(channel) {
            return Ok(out);
        }
        parsed.push(condition);
    }
    if parsed.is_empty() {
        return Ok(out);
    }

    let total = end - start;
    let stride = if total > MAX_SCAN_SAMPLES {
        total.div_ceil(MAX_SCAN_SAMPLES)
    } else {
        1
    };
    let has_advanced = parsed
        .iter()
        .any(|condition| matches!(condition, ParsedCondition::Advanced(_)));

    if !has_advanced {
        let simple: Vec<SimpleCondition> = parsed
            .iter()
            .filter_map(|condition| match condition {
                ParsedCondition::Simple(simple) => Some(*simple),
                ParsedCondition::Advanced(_) => None,
            })
            .collect();
        let (events, truncated) = simple_scan_all(wave, &simple, logic, start, end, stride)?;
        out.extend(events);
        out[0] = if truncated { 1.0 } else { 0.0 };
        return Ok(out);
    }

    let mut simple: Vec<SimpleCondition> = Vec::new();
    let mut advanced: Vec<AdvancedCondition> = Vec::new();
    for condition in parsed {
        match condition {
            ParsedCondition::Simple(item) => simple.push(item),
            ParsedCondition::Advanced(item) => advanced.push(item),
        }
    }

    let mut truncated = stride > 1;
    let mut lists: Vec<Vec<f64>> = Vec::with_capacity(advanced.len());
    for condition in &advanced {
        let events = advanced_events(wave, condition, start, end, stride)?;
        if events.len() >= MAX_TRIGGERS {
            truncated = true;
        }
        lists.push(events);
    }

    let step = wave.header.step;
    let tolerance_us = (step * stride as f64 * 2.0).max(1e-6);
    let mut events: Vec<f64>;

    if logic == 0 {
        // AND: start from the shortest advanced event list, require every
        // other advanced condition to coincide and simple conditions to hold.
        let mut order: Vec<usize> = (0..lists.len()).collect();
        order.sort_by_key(|&index| lists[index].len());
        let primary = order[0];
        events = lists[primary].clone();
        for &other in order.iter().skip(1) {
            events.retain(|time| {
                lists[other]
                    .iter()
                    .any(|candidate| (*candidate - *time).abs() <= tolerance_us)
            });
        }
        if !simple.is_empty() {
            events.retain(|time| {
                simple
                    .iter()
                    .all(|condition| simple_true_at(wave, condition, *time, step))
            });
        }
    } else {
        // OR: union of advanced events and matching simple condition events.
        events = Vec::new();
        for list in &lists {
            events.extend_from_slice(list);
        }
        for condition in &simple {
            let simple_events = simple_condition_events(wave, condition, start, end, stride)?;
            if simple_events.len() >= MAX_TRIGGERS {
                truncated = true;
            }
            events.extend(simple_events);
        }
        dedupe_sorted(&mut events, tolerance_us);
    }

    if events.len() > MAX_TRIGGERS {
        events.truncate(MAX_TRIGGERS);
        truncated = true;
    }
    out.extend(events);
    out[0] = if truncated { 1.0 } else { 0.0 };
    Ok(out)
}

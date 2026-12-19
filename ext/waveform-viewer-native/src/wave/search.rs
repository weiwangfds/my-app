//! Offline oscilloscope-style trigger search over chunked `.wfm` ranges.

use super::WaveFile;
use super::measure;

const MAX_TRIGGERS: usize = 500;
const MAX_SCAN_SAMPLES: usize = 2_000_000;
const CONDITION_FIELDS: usize = 6;

#[derive(Clone, Copy)]
struct TriggerCondition {
    channel: usize,
    mode: u8,
    op1: u8,
    value1: f32,
    tolerance1: f32,
    op2: u8,
    value2: f32,
    tolerance2: f32,
}

fn tolerance(value: f32) -> f32 {
    1e-3 * value.abs().max(1.0)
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

fn condition_matches(condition: &TriggerCondition, previous: Option<f32>, current: f32) -> bool {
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
    condition: &TriggerCondition,
    previous: Option<f32>,
    current: f32,
    previous_time: f64,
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
    if let Some(prior) = previous {
        if prior.is_finite()
            && current.is_finite()
            && ((prior <= value && current > value) || (prior >= value && current < value))
        {
            return measure::crossing_time(previous_time, prior, time, current, value);
        }
    }
    time
}

/// Search `[start, end)` for samples matching a trigger expression.
///
/// `conditions` is a flat list of 6-value records:
/// `[channel, mode, op1, value1, op2, value2]` where `mode` is 0 (level:
/// current sample satisfies op1/value1) or 1 (transition: previous sample
/// satisfies op1/value1 and current sample satisfies op2/value2); `op` is
/// 0 for `>`, 1 for `<`, 2 for `=`.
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
    if conditions_raw.is_empty() || conditions_raw.len() % CONDITION_FIELDS != 0 {
        return Ok(out);
    }
    if end <= start {
        return Ok(out);
    }
    let mut conditions = Vec::with_capacity(conditions_raw.len() / CONDITION_FIELDS);
    for record in conditions_raw.chunks_exact(CONDITION_FIELDS) {
        if !record.iter().all(|value| value.is_finite()) {
            return Ok(out);
        }
        let channel = record[0] as usize;
        if !wave.valid_channel(channel) {
            return Ok(out);
        }
        let mode = if record[1].round() == 1.0 { 1 } else { 0 };
        let op1 = record[2].round().clamp(0.0, 2.0) as u8;
        let value1 = record[3] as f32;
        let op2 = record[4].round().clamp(0.0, 2.0) as u8;
        let value2 = record[5] as f32;
        conditions.push(TriggerCondition {
            channel,
            mode,
            op1,
            value1,
            tolerance1: tolerance(value1),
            op2,
            value2,
            tolerance2: tolerance(value2),
        });
    }
    if conditions.is_empty() {
        return Ok(out);
    }

    let total = end - start;
    let stride = if total > MAX_SCAN_SAMPLES {
        total.div_ceil(MAX_SCAN_SAMPLES)
    } else {
        1
    };
    let chunk_rows = wave.header.chunk_rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let mut count = 0usize;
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
        for condition in &conditions {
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
            let mut first_prior: Option<f32> = None;
            for (condition_index, condition) in conditions.iter().enumerate() {
                if condition_index == 0 {
                    first_prior = previous_values[0];
                }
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
                if count >= MAX_TRIGGERS {
                    truncated = true;
                    break 'outer;
                }
                let event_time = if conditions.len() == 1 {
                    single_trigger_time(
                        &conditions[0],
                        first_prior,
                        channels[0][index],
                        previous_time,
                        time,
                    )
                } else {
                    time
                };
                out.push(event_time);
                count += 1;
            }
            previous_combined = combined;
            previous_time = time;
            index += stride;
        }
        pos = stop;
    }
    out[0] = if truncated { 1.0 } else { 0.0 };
    Ok(out)
}

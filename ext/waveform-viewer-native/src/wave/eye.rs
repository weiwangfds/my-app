//! Offline eye diagram folding and edge jitter analysis.

use super::{WaveFile, freq, measure};

const MAX_TRACES: usize = 64;
const TRACE_POINTS: usize = 96;
const MAX_CROSSINGS: usize = 4000;
const MAX_SCAN_SAMPLES: usize = 2_000_000;

/// Folds a two-unit-interval eye diagram around rising threshold crossings.
///
/// When `period` is positive, a single eye is built for that unit interval.
/// When `period` is 0 or negative, active frequencies are detected while
/// ignoring idle gaps; one eye is produced per detected frequency.
///
/// Returns `[eye_count, ...eyes]`, where each eye is
/// `[period_us, frequency_hz, rms_jitter_us, pp_jitter_us, eye_height,
/// eye_width_us, trace_count, point_count, ...samples]`.
pub(super) fn analyze_eye(
    wave: &mut WaveFile,
    channel: usize,
    threshold: f64,
    period: f64,
    start: usize,
    end: usize,
) -> Result<Vec<f64>, String> {
    if end <= start || !threshold.is_finite() {
        return Ok(vec![0.0]);
    }
    if period.is_finite() && period > 0.0 {
        return analyze_fixed_period(wave, channel, threshold, period, start, end);
    }
    let groups = freq::detect_frequencies(wave, channel, start, end)?;
    if groups.is_empty() {
        return Ok(vec![0.0]);
    }
    let mut eyes: Vec<f64> = Vec::new();
    for group in groups {
        if let Some(eye) = build_eye(
            wave,
            channel,
            threshold,
            group.period,
            &group.starts,
            &group.crossings,
        )? {
            eyes.extend_from_slice(&eye);
        }
    }
    if eyes.is_empty() {
        return Ok(vec![0.0]);
    }
    // Count eyes by re-parsing the concatenated records.
    let mut count = 0usize;
    let mut cursor = 0usize;
    while cursor + 8 <= eyes.len() {
        let traces = eyes[cursor + 6].max(0.0).round() as usize;
        let points = eyes[cursor + 7].max(0.0).round() as usize;
        let size = 8 + traces * points;
        if cursor + size > eyes.len() {
            break;
        }
        count += 1;
        cursor += size;
    }
    if cursor != eyes.len() {
        return Ok(vec![0.0]);
    }
    let mut out = Vec::with_capacity(1 + eyes.len());
    out.push(count as f64);
    out.extend(eyes);
    Ok(out)
}

fn scan_rising_crossings(
    wave: &mut WaveFile,
    channel: usize,
    threshold: f32,
    start: usize,
    end: usize,
) -> Result<(Vec<f64>, f64, f64), String> {
    let chunk_rows = wave.header.chunk_rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let total = end - start;
    let stride = if total > MAX_SCAN_SAMPLES {
        total.div_ceil(MAX_SCAN_SAMPLES)
    } else {
        1
    };
    let mut crossings = Vec::new();
    let mut first_time = f64::NAN;
    let mut last_time = f64::NAN;
    let mut prev: Option<(f64, f32)> = None;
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
        let count = times.len().min(values.len());
        let mut index = 0usize;
        while index < count {
            let time = times[index];
            let value = values[index];
            if !time.is_finite() || !value.is_finite() {
                prev = None;
                index += stride;
                continue;
            }
            if !first_time.is_finite() {
                first_time = time;
            }
            last_time = time;
            if let Some((prior_time, prior_value)) = prev {
                if prior_value <= threshold && value > threshold {
                    crossings.push(measure::crossing_time(
                        prior_time,
                        prior_value,
                        time,
                        value,
                        threshold,
                    ));
                    if crossings.len() >= MAX_CROSSINGS {
                        break;
                    }
                }
            }
            prev = Some((time, value));
            index += stride;
        }
        pos = stop;
    }
    Ok((crossings, first_time, last_time))
}

fn analyze_fixed_period(
    wave: &mut WaveFile,
    channel: usize,
    threshold: f64,
    period: f64,
    start: usize,
    end: usize,
) -> Result<Vec<f64>, String> {
    let (crossings, first_time, last_time) =
        scan_rising_crossings(wave, channel, threshold as f32, start, end)?;
    if crossings.is_empty() || !first_time.is_finite() || !last_time.is_finite() {
        return Ok(vec![0.0]);
    }
    let reference = crossings[0];
    let span_traces = last_time - reference;
    let available_cycles = if span_traces >= period * 2.0 {
        ((span_traces / period).floor() as usize).max(1)
    } else {
        1
    };
    let trace_starts: Vec<f64> = (0..available_cycles)
        .map(|cycle| reference + cycle as f64 * period)
        .collect();
    let Some(eye) = build_eye(
        wave,
        channel,
        threshold,
        period,
        &trace_starts,
        &crossings,
    )?
    else {
        return Ok(vec![0.0]);
    };
    let mut out = Vec::with_capacity(1 + eye.len());
    out.push(1.0);
    out.extend(eye);
    Ok(out)
}

fn build_eye(
    wave: &mut WaveFile,
    channel: usize,
    threshold: f64,
    period: f64,
    all_starts: &[f64],
    all_crossings: &[f64],
) -> Result<Option<Vec<f64>>, String> {
    if !(period > 0.0) || all_starts.is_empty() || all_crossings.is_empty() {
        return Ok(None);
    }
    let reference = all_crossings[0];
    let mut phases: Vec<f64> = Vec::with_capacity(all_crossings.len());
    for &crossing in all_crossings {
        let mut phase = (crossing - reference) % period;
        if phase > period / 2.0 {
            phase -= period;
        } else if phase < -period / 2.0 {
            phase += period;
        }
        phases.push(phase);
    }
    let mean_phase = phases.iter().sum::<f64>() / phases.len() as f64;
    let variance = phases
        .iter()
        .map(|phase| {
            let diff = phase - mean_phase;
            diff * diff
        })
        .sum::<f64>()
        / phases.len() as f64;
    let rms_jitter = variance.sqrt();
    let (lo, hi) = phases
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), &phase| {
            (lo.min(phase), hi.max(phase))
        });
    let pp_jitter = if lo.is_finite() && hi.is_finite() {
        hi - lo
    } else {
        0.0
    };
    let eye_width = (period - pp_jitter).max(0.0);

    let trace_count = all_starts.len().min(MAX_TRACES);
    let trace_starts: Vec<f64> = if all_starts.len() <= MAX_TRACES {
        all_starts.to_vec()
    } else {
        (0..MAX_TRACES)
            .map(|index| {
                let pos = index * (all_starts.len() - 1) / (MAX_TRACES - 1);
                all_starts[pos]
            })
            .collect()
    };
    let point_count = TRACE_POINTS;
    let mut samples = Vec::with_capacity(trace_starts.len() * point_count);
    let mut high_count = 0usize;
    let mut low_count = 0usize;
    let mut high_sum = 0.0f64;
    let mut low_sum = 0.0f64;
    for &trace_start in &trace_starts {
        for point in 0..point_count {
            let fraction = point as f64 / (point_count - 1) as f64;
            let time = trace_start + fraction * period * 2.0;
            let value = wave.sample(channel as f64, time);
            samples.push(value);
        }
        for center in [0.5, 1.5] {
            let value = wave.sample(channel as f64, trace_start + center * period);
            if value.is_finite() {
                if value > threshold {
                    high_count += 1;
                    high_sum += value;
                } else {
                    low_count += 1;
                    low_sum += value;
                }
            }
        }
    }
    let eye_height = if high_count > 0 && low_count > 0 {
        high_sum / high_count as f64 - low_sum / low_count as f64
    } else {
        0.0
    };
    let mut out = Vec::with_capacity(8 + samples.len());
    out.push(period);
    out.push(1_000_000.0 / period);
    out.push(rms_jitter);
    out.push(pp_jitter);
    out.push(eye_height);
    out.push(eye_width);
    out.push(trace_count as f64);
    out.push(point_count as f64);
    out.extend(samples);
    Ok(Some(out))
}

//! Offline eye diagram folding and edge jitter analysis.

use super::{WaveFile, measure};

const MAX_TRACES: usize = 64;
const TRACE_POINTS: usize = 96;
const MAX_CROSSINGS: usize = 4000;
const MAX_SCAN_SAMPLES: usize = 2_000_000;

/// Folds a two-unit-interval eye diagram around rising threshold crossings.
///
/// Returns `[period_us, rms_jitter_us, pp_jitter_us, eye_height,
/// eye_width_us, trace_count, point_count, ...samples]`, or an empty array
/// when no rising crossing is found.
pub(super) fn analyze_eye(
    wave: &mut WaveFile,
    channel: usize,
    threshold: f64,
    period: f64,
    start: usize,
    end: usize,
) -> Result<Vec<f64>, String> {
    if end <= start || !threshold.is_finite() || !period.is_finite() || !(period > 0.0) {
        return Ok(Vec::new());
    }
    let threshold_f32 = threshold as f32;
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
    let mut crossings: Vec<f64> = Vec::new();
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
                if prior_value <= threshold_f32 && value > threshold_f32 {
                    crossings.push(measure::crossing_time(
                        prior_time,
                        prior_value,
                        time,
                        value,
                        threshold_f32,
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
    if crossings.is_empty() || !first_time.is_finite() || !last_time.is_finite() {
        return Ok(Vec::new());
    }

    let reference = crossings[0];
    let mut phases: Vec<f64> = Vec::with_capacity(crossings.len());
    for &crossing in &crossings {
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
    let pp_jitter = phases
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), &phase| {
            (lo.min(phase), hi.max(phase))
        });
    let pp_jitter = if pp_jitter.0.is_finite() && pp_jitter.1.is_finite() {
        pp_jitter.1 - pp_jitter.0
    } else {
        0.0
    };
    let eye_width = (period - pp_jitter).max(0.0);

    let span_traces = last_time - reference;
    let available_cycles = if span_traces >= period * 2.0 {
        let count = (span_traces / period).floor() as usize;
        count.max(1)
    } else {
        1
    };
    let trace_step = available_cycles.div_ceil(MAX_TRACES).max(1);
    let trace_starts: Vec<f64> = (0..available_cycles)
        .step_by(trace_step)
        .take(MAX_TRACES)
        .map(|cycle| reference + cycle as f64 * period)
        .collect();
    let trace_count = trace_starts.len();
    let point_count = TRACE_POINTS;
    let mut samples = Vec::with_capacity(trace_count * point_count);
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

    let mut out = Vec::with_capacity(7 + samples.len());
    out.push(period);
    out.push(rms_jitter);
    out.push(pp_jitter);
    out.push(eye_height);
    out.push(eye_width);
    out.push(trace_count as f64);
    out.push(point_count as f64);
    out.extend(samples);
    Ok(out)
}

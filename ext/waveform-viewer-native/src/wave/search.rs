//! Offline event search over chunked `.wfm` ranges.

use super::WaveFile;
use super::measure::{crossing_time, measure_channel, VBASE, VTOP};

const MAX_EVENTS: usize = 500;
const MAX_SCAN_SAMPLES: usize = 2_000_000;

/// Search `[start, end)` for one event kind:
/// 0 rising edge, 1 falling edge, 2 positive pulse, 3 negative pulse.
///
/// Returns `[truncated, time_us, width_us, time_us, width_us, ...]`.
/// Edge events have width 0; pulse events start at the leading crossing.
pub(super) fn search_events(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
    kind: u8,
) -> Result<Vec<f64>, String> {
    let mut out = vec![0.0];
    let total = end.saturating_sub(start);
    if total < 2 {
        return Ok(out);
    }
    let metrics = measure_channel(wave, channel, start, end)?;
    let vtop = metrics[VTOP];
    let vbase = metrics[VBASE];
    if !vtop.is_finite() || !vbase.is_finite() || !(vtop > vbase) {
        return Ok(out);
    }
    let threshold = ((vtop + vbase) / 2.0) as f32;
    let stride = if total > MAX_SCAN_SAMPLES {
        (total + MAX_SCAN_SAMPLES - 1) / MAX_SCAN_SAMPLES
    } else {
        1
    };
    let chunk_rows = wave.header.chunk_rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let mut count = 0usize;
    let mut truncated = stride > 1;
    let mut push_event = |time: f64, width: f64| -> bool {
        if count >= MAX_EVENTS {
            truncated = true;
            return false;
        }
        out.push(time);
        out.push(width);
        count += 1;
        true
    };
    let mut pos = start;
    let mut previous_valid = false;
    let mut previous_time = 0.0f64;
    let mut previous_value = 0.0f32;
    let mut active_pulse: Option<f64> = None;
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
        let values = wave.channel_values(ci, channel, local_start, local_end)?;
        let times = wave.time_values(ci, local_start, local_end)?;
        let available = values.len().min(times.len());
        let mut index = 0usize;
        while index < available {
            let value = values[index];
            let time = times[index];
            if !value.is_finite() || !time.is_finite() {
                previous_valid = false;
                active_pulse = None;
                index += stride;
                continue;
            }
            if previous_valid {
                let rising = previous_value <= threshold && value > threshold;
                let falling = previous_value >= threshold && value < threshold;
                if rising || falling {
                    let crossing = crossing_time(previous_time, previous_value, time, value, threshold);
                    match kind {
                        0 => {
                            if rising && !push_event(crossing, 0.0) {
                                break 'outer;
                            }
                        }
                        1 => {
                            if falling && !push_event(crossing, 0.0) {
                                break 'outer;
                            }
                        }
                        2 => {
                            if rising {
                                active_pulse = Some(crossing);
                            } else if falling {
                                if let Some(start_time) = active_pulse.take() {
                                    let width = crossing - start_time;
                                    if width > 0.0 && !push_event(start_time, width) {
                                        break 'outer;
                                    }
                                }
                            }
                        }
                        _ => {
                            if falling {
                                active_pulse = Some(crossing);
                            } else if rising {
                                if let Some(start_time) = active_pulse.take() {
                                    let width = crossing - start_time;
                                    if width > 0.0 && !push_event(start_time, width) {
                                        break 'outer;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            previous_valid = true;
            previous_value = value;
            previous_time = time;
            index += stride;
        }
        pos = stop;
    }
    out[0] = if truncated { 1.0 } else { 0.0 };
    Ok(out)
}

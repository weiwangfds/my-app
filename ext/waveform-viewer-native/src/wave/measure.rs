//! Offline automatic waveform measurements.
//!
//! Metric set and edge/level approach adapted from `hantek-oscilloscope`'s
//! `h6022-dsp/src/measure.rs` (Apache-2.0), reworked to read chunked `.wfm`
//! ranges instead of an in-memory sample buffer.

use super::{STATS_SAMPLE_LIMIT, STATS_WINDOW_SAMPLES, STATS_WINDOWS, WaveFile};

/// Number of `f64` values returned per channel by [`WaveFile::stats`].
pub(crate) const MEASURE_FIELDS: usize = 20;

/// Field indices in the flat `stats` result, per channel.
pub(crate) const VMIN: usize = 0;
pub(crate) const VMAX: usize = 1;
pub(crate) const VPP: usize = 2;
pub(crate) const VMEAN: usize = 3;
pub(crate) const VRMS: usize = 4;
pub(crate) const FREQUENCY_HZ: usize = 5;
pub(crate) const DUTY_PCT: usize = 6;
pub(crate) const AC_RMS: usize = 7;
pub(crate) const VTOP: usize = 8;
pub(crate) const VBASE: usize = 9;
pub(crate) const VAMP: usize = 10;
pub(crate) const PERIOD_US: usize = 11;
pub(crate) const RISE_TIME_US: usize = 12;
pub(crate) const FALL_TIME_US: usize = 13;
pub(crate) const PULSE_WIDTH_POS_US: usize = 14;
pub(crate) const PULSE_WIDTH_NEG_US: usize = 15;
pub(crate) const OVERSHOOT_PCT: usize = 16;
pub(crate) const PRESHOOT_PCT: usize = 17;
pub(crate) const RISING_EDGES: usize = 18;
pub(crate) const FALLING_EDGES: usize = 19;

const BINS: usize = 256;
const MIN_SIGNAL_STEPS: f32 = 4.0;

struct Segment {
    times: Vec<f64>,
    values: Vec<f32>,
}

#[derive(Clone, Copy)]
struct Edge {
    rising: bool,
    base: usize,
    t: f64,
}

fn collect_segment(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
) -> Result<Segment, String> {
    let chunk_rows = wave.header.chunk_rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let capacity = end.saturating_sub(start);
    let mut times = Vec::with_capacity(capacity);
    let mut values = Vec::with_capacity(capacity);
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
        let vals = wave.channel_values(ci, channel, local_start, local_end)?;
        let tms = wave.time_values(ci, local_start, local_end)?;
        let count = vals.len().min(tms.len());
        values.extend_from_slice(&vals[..count]);
        times.extend_from_slice(&tms[..count]);
        if count == 0 {
            break;
        }
        pos = chunk_start + local_start + count;
    }
    Ok(Segment { times, values })
}

fn collect_segments(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
) -> Result<Vec<Segment>, String> {
    let total = end.saturating_sub(start);
    if total == 0 {
        return Ok(Vec::new());
    }
    if total <= STATS_SAMPLE_LIMIT {
        return Ok(vec![collect_segment(wave, channel, start, end)?]);
    }
    let window_len = STATS_WINDOW_SAMPLES.min(total);
    let slots = STATS_WINDOWS.max(1);
    let denom = (slots - 1).max(1) as u64;
    let mut segments = Vec::with_capacity(slots);
    for w in 0..slots {
        let offset = (((total - window_len) as u64 * w as u64) / denom) as usize;
        let win_start = start + offset;
        let win_end = (win_start + window_len).min(end);
        if win_end > win_start {
            segments.push(collect_segment(wave, channel, win_start, win_end)?);
        }
    }
    Ok(segments)
}

/// Minimum positive difference between distinct sample values. Ideal
/// two-level signals return zero, while quantized noise has a visible step.
fn quantum(segments: &[Segment]) -> f32 {
    let mut values: Vec<f32> = Vec::new();
    for segment in segments {
        for &value in &segment.values {
            if value.is_finite() {
                values.push(value);
            }
        }
    }
    if values.len() < 3 {
        return 0.0;
    }
    values.sort_unstable_by(f32::total_cmp);
    values.dedup_by(|a, b| *a == *b);
    if values.len() < 3 {
        return 0.0;
    }
    values
        .windows(2)
        .map(|pair| pair[1] - pair[0])
        .filter(|delta| *delta > 0.0)
        .fold(f32::INFINITY, f32::min)
        .min(f32::MAX)
}

/// Stable high and low levels: the histogram mode in the upper and lower half
/// of the sample range, averaged over the winning bin.
fn levels(segments: &[Segment], vmin: f32, vmax: f32) -> (f32, f32) {
    if !vmin.is_finite() || !vmax.is_finite() || !(vmax > vmin) {
        return (vmin, vmin);
    }
    let span = vmax - vmin;
    let mut counts = [0u64; BINS];
    let mut sums = [0.0f64; BINS];
    for segment in segments {
        for &value in &segment.values {
            if !value.is_finite() {
                continue;
            }
            let bin = (((value - vmin) / span) * (BINS - 1) as f32).floor();
            let index = bin.clamp(0.0, (BINS - 1) as f32) as usize;
            counts[index] += 1;
            sums[index] += f64::from(value);
        }
    }
    let mid = BINS / 2;
    let top_bin = (mid..BINS)
        .max_by_key(|&index| counts[index])
        .unwrap_or(BINS - 1);
    let base_bin = (0..=mid)
        .max_by_key(|&index| counts[index])
        .unwrap_or(0);
    let top = if counts[top_bin] > 0 {
        (sums[top_bin] / counts[top_bin] as f64) as f32
    } else {
        vmax
    };
    let base = if counts[base_bin] > 0 {
        (sums[base_bin] / counts[base_bin] as f64) as f32
    } else {
        vmin
    };
    (top, base)
}

#[inline]
pub(super) fn crossing_time(t0: f64, v0: f32, t1: f64, v1: f32, threshold: f32) -> f64 {
    if !(t1 > t0) {
        return t0;
    }
    let delta = f64::from(v1) - f64::from(v0);
    let fraction = if delta.abs() > 1e-12 {
        ((f64::from(threshold) - f64::from(v0)) / delta).clamp(0.0, 1.0)
    } else {
        0.0
    };
    t0 + (t1 - t0) * fraction
}

fn collect_edges(segment: &Segment, mid: f32) -> Vec<Edge> {
    let n = segment.times.len().min(segment.values.len());
    let mut edges = Vec::new();
    let mut previous_valid = false;
    let mut previous_value = 0.0f32;
    for i in 0..n {
        let value = segment.values[i];
        let time = segment.times[i];
        if !value.is_finite() || !time.is_finite() {
            previous_valid = false;
            continue;
        }
        if previous_valid {
            let pv = previous_value;
            let pt = segment.times[i - 1];
            if pv <= mid && value > mid {
                edges.push(Edge {
                    rising: true,
                    base: i - 1,
                    t: crossing_time(pt, pv, time, value, mid),
                });
            } else if pv >= mid && value < mid {
                edges.push(Edge {
                    rising: false,
                    base: i - 1,
                    t: crossing_time(pt, pv, time, value, mid),
                });
            }
        }
        previous_valid = true;
        previous_value = value;
    }
    edges
}

/// Find the nearest threshold crossing pair starting from the pair whose second
/// sample index is `start_pair`, scanning forward or backward.
fn find_crossing(
    segment: &Segment,
    start_pair: usize,
    threshold: f32,
    rising: bool,
    forward: bool,
) -> Option<f64> {
    let n = segment.times.len().min(segment.values.len());
    if n < 2 {
        return None;
    }
    let max_pair = n - 1;
    let start = start_pair.clamp(1, max_pair);
    let check = |i: usize| -> Option<f64> {
        let v0 = segment.values[i - 1];
        let v1 = segment.values[i];
        let t0 = segment.times[i - 1];
        let t1 = segment.times[i];
        if !v0.is_finite() || !v1.is_finite() || !t0.is_finite() || !t1.is_finite() {
            return None;
        }
        let hit = if rising {
            v0 <= threshold && v1 > threshold
        } else {
            v0 >= threshold && v1 < threshold
        };
        hit.then(|| crossing_time(t0, v0, t1, v1, threshold))
    };
    if forward {
        for i in start..=max_pair {
            if let Some(time) = check(i) {
                return Some(time);
            }
        }
    } else {
        for i in (1..=start).rev() {
            if let Some(time) = check(i) {
                return Some(time);
            }
        }
    }
    None
}

pub(super) fn measure_channel(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
) -> Result<[f64; MEASURE_FIELDS], String> {
    let mut out = [f64::NAN; MEASURE_FIELDS];
    out[RISING_EDGES] = 0.0;
    out[FALLING_EDGES] = 0.0;
    if end <= start {
        return Ok(out);
    }
    let segments = collect_segments(wave, channel, start, end)?;
    let mut vmin = f32::INFINITY;
    let mut vmax = f32::NEG_INFINITY;
    let mut sum = 0.0f64;
    let mut sumsq = 0.0f64;
    let mut count = 0u64;
    for segment in &segments {
        for &value in &segment.values {
            if !value.is_finite() {
                continue;
            }
            if value < vmin {
                vmin = value;
            }
            if value > vmax {
                vmax = value;
            }
            let wide = f64::from(value);
            sum += wide;
            sumsq += wide * wide;
            count += 1;
        }
    }
    if count == 0 || !vmin.is_finite() || !vmax.is_finite() {
        return Ok(out);
    }
    let mean = sum / count as f64;
    let rms = (sumsq / count as f64).sqrt();
    let ac_rms = (rms * rms - mean * mean).max(0.0).sqrt();
    let (vtop, vbase) = levels(&segments, vmin, vmax);
    let vamp = vtop - vbase;
    let vpp = vmax - vmin;
    let mid = (vtop + vbase) / 2.0;

    out[VMIN] = f64::from(vmin);
    out[VMAX] = f64::from(vmax);
    out[VPP] = f64::from(vpp);
    out[VMEAN] = mean;
    out[VRMS] = rms;
    out[AC_RMS] = ac_rms;
    out[VTOP] = f64::from(vtop);
    out[VBASE] = f64::from(vbase);
    out[VAMP] = f64::from(vamp);

    let mut above = 0u64;
    let mut total = 0u64;
    for segment in &segments {
        for &value in &segment.values {
            if !value.is_finite() {
                continue;
            }
            total += 1;
            if value > mid {
                above += 1;
            }
        }
    }
    if vpp > 1e-12 && total > 0 {
        out[DUTY_PCT] = above as f64 / total as f64 * 100.0;
    }

    let quantum = quantum(&segments);
    let is_signal = vamp > 0.0 && vamp >= MIN_SIGNAL_STEPS * quantum;
    if !is_signal {
        return Ok(out);
    }
    out[OVERSHOOT_PCT] = f64::from((vmax - vtop) / vamp * 100.0);
    out[PRESHOOT_PCT] = f64::from((vbase - vmin) / vamp * 100.0);

    let lo = vbase + 0.1 * vamp;
    let hi = vbase + 0.9 * vamp;
    let mut rising_edges = 0u64;
    let mut falling_edges = 0u64;
    let mut period_sum = 0.0f64;
    let mut period_count = 0u64;
    let mut rise_sum = 0.0f64;
    let mut rise_count = 0u64;
    let mut fall_sum = 0.0f64;
    let mut fall_count = 0u64;
    let mut pos_sum = 0.0f64;
    let mut pos_count = 0u64;
    let mut neg_sum = 0.0f64;
    let mut neg_count = 0u64;

    for segment in &segments {
        let edges = collect_edges(segment, mid);
        if edges.is_empty() {
            continue;
        }
        let mut previous_rise: Option<f64> = None;
        let mut pending_rise: Option<f64> = None;
        let mut pending_fall: Option<f64> = None;
        for edge in &edges {
            if edge.rising {
                rising_edges += 1;
                if let Some(t) = previous_rise {
                    let dt = edge.t - t;
                    if dt > 0.0 {
                        period_sum += dt;
                        period_count += 1;
                    }
                }
                previous_rise = Some(edge.t);
                if let Some(t_fall) = pending_fall.take() {
                    let dt = edge.t - t_fall;
                    if dt > 0.0 {
                        neg_sum += dt;
                        neg_count += 1;
                    }
                }
                pending_rise = Some(edge.t);
            } else {
                falling_edges += 1;
                if let Some(t_rise) = pending_rise.take() {
                    let dt = edge.t - t_rise;
                    if dt > 0.0 {
                        pos_sum += dt;
                        pos_count += 1;
                    }
                }
                pending_fall = Some(edge.t);
            }
        }
        let pair_start = 1usize;
        for edge in &edges {
            let start_pair = edge.base + 1;
            if edge.rising {
                let t_lo = find_crossing(segment, start_pair.max(pair_start), lo, true, false);
                let t_hi = find_crossing(segment, start_pair.max(pair_start), hi, true, true);
                if let (Some(t_lo), Some(t_hi)) = (t_lo, t_hi) {
                    if t_hi > t_lo {
                        rise_sum += t_hi - t_lo;
                        rise_count += 1;
                    }
                }
            } else {
                let t_hi = find_crossing(segment, start_pair.max(pair_start), hi, false, false);
                let t_lo = find_crossing(segment, start_pair.max(pair_start), lo, false, true);
                if let (Some(t_hi), Some(t_lo)) = (t_hi, t_lo) {
                    if t_lo > t_hi {
                        fall_sum += t_lo - t_hi;
                        fall_count += 1;
                    }
                }
            }
        }
    }

    out[RISING_EDGES] = rising_edges as f64;
    out[FALLING_EDGES] = falling_edges as f64;
    if period_count > 0 {
        let period = period_sum / period_count as f64;
        out[PERIOD_US] = period;
        if period > 0.0 {
            out[FREQUENCY_HZ] = 1_000_000.0 / period;
            if pos_count > 0 {
                let width = pos_sum / pos_count as f64;
                if width > 0.0 && width <= period * 1.05 {
                    out[DUTY_PCT] = (width / period * 100.0).min(100.0);
                }
            }
        }
    }
    if rise_count > 0 {
        out[RISE_TIME_US] = rise_sum / rise_count as f64;
    }
    if fall_count > 0 {
        out[FALL_TIME_US] = fall_sum / fall_count as f64;
    }
    if pos_count > 0 {
        out[PULSE_WIDTH_POS_US] = pos_sum / pos_count as f64;
    }
    if neg_count > 0 {
        out[PULSE_WIDTH_NEG_US] = neg_sum / neg_count as f64;
    }
    if !out[DUTY_PCT].is_finite() && pos_count > 0 && neg_count > 0 && pos_sum + neg_sum > 0.0 {
        out[DUTY_PCT] = pos_sum / (pos_sum + neg_sum) * 100.0;
    }
    Ok(out)
}

/// Normalized amplitude histogram over `[start, end)`:
/// `[vmin, vmax, ...fractions]` with `bins` fractions summing to 1.
pub(super) fn histogram_channel(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
    bins: usize,
) -> Result<Vec<f64>, String> {
    let bins = bins.clamp(8, 256);
    let segments = collect_segments(wave, channel, start, end)?;
    let mut vmin = f32::INFINITY;
    let mut vmax = f32::NEG_INFINITY;
    let mut total = 0u64;
    for segment in &segments {
        for &value in &segment.values {
            if !value.is_finite() {
                continue;
            }
            if value < vmin {
                vmin = value;
            }
            if value > vmax {
                vmax = value;
            }
            total += 1;
        }
    }
    if total == 0 || !vmin.is_finite() || !vmax.is_finite() {
        let mut out = vec![f64::NAN, f64::NAN];
        out.extend(std::iter::repeat_n(0.0, bins));
        return Ok(out);
    }
    let mut counts = vec![0u64; bins];
    if vmax > vmin {
        let span = vmax - vmin;
        for segment in &segments {
            for &value in &segment.values {
                if !value.is_finite() {
                    continue;
                }
                let bin = (((value - vmin) / span) * (bins - 1) as f32).floor();
                let index = bin.clamp(0.0, (bins - 1) as f32) as usize;
                counts[index] += 1;
            }
        }
    } else {
        counts[0] = total;
    }
    let mut out = Vec::with_capacity(2 + bins);
    out.push(f64::from(vmin));
    out.push(f64::from(vmax));
    for count in counts {
        out.push(count as f64 / total as f64);
    }
    Ok(out)
}

//! Active-frequency detection over chunked waveform ranges.

use super::{WaveFile, measure};

const MAX_SCAN_SAMPLES: usize = 2_000_000;
const MAX_EDGES: usize = 100_000;
const MAX_GROUPS: usize = 4;
const IDLE_WINDOW: usize = 4;
const IDLE_FACTOR: f64 = 4.0;
const CLUSTER_TOLERANCE: f64 = 0.15;

#[derive(Clone, Copy)]
struct EdgePoint {
    time: f64,
    rising: bool,
}

#[derive(Clone, Copy)]
struct Cycle {
    period: f64,
    start: f64,
    end: f64,
}

pub(super) struct FrequencyGroup {
    pub(super) period: f64,
    pub(super) starts: Vec<f64>,
    pub(super) crossings: Vec<f64>,
}

fn median(values: &mut [f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_by(|a, b| a.total_cmp(b));
    Some(values[values.len() / 2])
}

/// Marks gaps that are much longer than their local active neighbourhood.
///
/// Idle stretches between bursts show up as isolated large gaps. A genuine
/// low-frequency burst has similarly large gaps on both sides, so it is kept.
pub(super) fn idle_gap_flags(gaps: &[f64], factor: f64) -> Vec<bool> {
    let mut flags = vec![false; gaps.len()];
    for index in 0..gaps.len() {
        let gap = gaps[index];
        if !gap.is_finite() || !(gap > 0.0) {
            continue;
        }
        let mut before: Vec<f64> = gaps[index.saturating_sub(IDLE_WINDOW)..index]
            .iter()
            .copied()
            .filter(|value| value.is_finite() && *value > 0.0)
            .collect();
        let mut after: Vec<f64> = gaps[index + 1..(index + 1 + IDLE_WINDOW).min(gaps.len())]
            .iter()
            .copied()
            .filter(|value| value.is_finite() && *value > 0.0)
            .collect();
        let before_median = median(&mut before);
        let after_median = median(&mut after);
        let reference = match (before_median, after_median) {
            (Some(a), Some(b)) => a.max(b),
            (Some(a), None) => a,
            (None, Some(b)) => b,
            (None, None) => continue,
        };
        if reference > 0.0 && gap > reference * factor {
            flags[index] = true;
        }
    }
    flags
}

/// Periods between consecutive rising timestamps, excluding idle gaps.
pub(super) fn active_rising_periods(times: &[f64]) -> Vec<f64> {
    if times.len() < 2 {
        return Vec::new();
    }
    let periods: Vec<f64> = times
        .windows(2)
        .map(|pair| pair[1] - pair[0])
        .collect();
    let flags = idle_gap_flags(&periods, IDLE_FACTOR);
    periods
        .into_iter()
        .zip(flags)
        .filter(|(period, idle)| period.is_finite() && *period > 0.0 && !*idle)
        .map(|(period, _)| period)
        .collect()
}

fn channel_midpoint(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
) -> Result<f64, String> {
    let chunk_rows = wave.header.chunk_rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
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
        let values = wave.channel_values(
            ci,
            channel,
            pos - chunk_start,
            stop - chunk_start,
        )?;
        for &value in &values {
            if value.is_finite() {
                let wide = f64::from(value);
                lo = lo.min(wide);
                hi = hi.max(wide);
            }
        }
        pos = stop;
    }
    if lo.is_finite() && hi.is_finite() && hi > lo {
        Ok((lo + hi) / 2.0)
    } else {
        Ok(0.5)
    }
}

fn collect_edges(
    wave: &mut WaveFile,
    channel: usize,
    threshold: f32,
    start: usize,
    end: usize,
) -> Result<Vec<EdgePoint>, String> {
    let chunk_rows = wave.header.chunk_rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let total = end.saturating_sub(start);
    let stride = if total > MAX_SCAN_SAMPLES {
        total.div_ceil(MAX_SCAN_SAMPLES)
    } else {
        1
    };
    let mut edges = Vec::new();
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
            if let Some((prior_time, prior_value)) = prev {
                if prior_value <= threshold && value > threshold {
                    let crossing = measure::crossing_time(
                        prior_time,
                        prior_value,
                        time,
                        value,
                        threshold,
                    );
                    edges.push(EdgePoint {
                        time: crossing,
                        rising: true,
                    });
                } else if prior_value >= threshold && value < threshold {
                    let crossing = measure::crossing_time(
                        prior_time,
                        prior_value,
                        time,
                        value,
                        threshold,
                    );
                    edges.push(EdgePoint {
                        time: crossing,
                        rising: false,
                    });
                }
                if edges.len() >= MAX_EDGES {
                    return Ok(edges);
                }
            }
            prev = Some((time, value));
            index += stride;
        }
        pos = stop;
    }
    Ok(edges)
}

fn collect_cycles(edges: &[EdgePoint]) -> Vec<Cycle> {
    if edges.len() < 2 {
        return Vec::new();
    }
    let gaps: Vec<f64> = edges.windows(2).map(|pair| pair[1].time - pair[0].time).collect();
    let idle = idle_gap_flags(&gaps, IDLE_FACTOR);
    let mut cycles = Vec::new();
    let mut run_start = 0usize;
    let flush = |from: usize, to: usize, cycles: &mut Vec<Cycle>| {
        let mut previous_rise: Option<f64> = None;
        for edge in &edges[from..=to] {
            if !edge.rising {
                continue;
            }
            if let Some(prior) = previous_rise {
                let period = edge.time - prior;
                if period.is_finite() && period > 0.0 {
                    cycles.push(Cycle {
                        period,
                        start: prior,
                        end: edge.time,
                    });
                }
            }
            previous_rise = Some(edge.time);
        }
    };
    for index in 0..idle.len() {
        if idle[index] {
            if index < edges.len() {
                flush(run_start, index, &mut cycles);
            }
            run_start = index + 1;
        }
    }
    if run_start < edges.len() {
        flush(run_start, edges.len() - 1, &mut cycles);
    }
    cycles
}

/// Detects active frequencies, removing idle gaps and splitting distinct bands.
pub(super) fn detect_frequencies(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
) -> Result<Vec<FrequencyGroup>, String> {
    if end <= start {
        return Ok(Vec::new());
    }
    let threshold = channel_midpoint(wave, channel, start, end)? as f32;
    let edges = collect_edges(wave, channel, threshold, start, end)?;
    let mut cycles = collect_cycles(&edges);
    if cycles.is_empty() {
        return Ok(Vec::new());
    }
    let total_cycles = cycles.len();
    cycles.sort_by(|a, b| a.period.total_cmp(&b.period));
    let mut clusters: Vec<Vec<Cycle>> = Vec::new();
    for cycle in cycles {
        let merged = clusters.last_mut().and_then(|cluster| {
            let center =
                cluster.iter().map(|item| item.period).sum::<f64>() / cluster.len() as f64;
            (center > 0.0 && (cycle.period - center).abs() <= center * CLUSTER_TOLERANCE)
                .then_some(cluster)
        });
        if let Some(cluster) = merged {
            cluster.push(cycle);
        } else {
            clusters.push(vec![cycle]);
        }
    }
    let min_count = if total_cycles >= 4 {
        (total_cycles / 100).max(2)
    } else {
        1
    };
    let clusters: Vec<Vec<Cycle>> = clusters
        .into_iter()
        .filter(|cluster| cluster.len() >= min_count)
        .collect();
    if clusters.is_empty() {
        return Ok(Vec::new());
    }
    let mut groups: Vec<FrequencyGroup> = clusters
        .into_iter()
        .map(|cluster| {
            let count = cluster.len() as f64;
            let period = cluster.iter().map(|cycle| cycle.period).sum::<f64>() / count;
            let mut starts: Vec<f64> = cluster.iter().map(|cycle| cycle.start).collect();
            let mut crossings: Vec<f64> = cluster
                .iter()
                .flat_map(|cycle| [cycle.start, cycle.end])
                .collect();
            starts.sort_by(|a, b| a.total_cmp(b));
            crossings.sort_by(|a, b| a.total_cmp(b));
            crossings.dedup_by(|a, b| (*a - *b).abs() < 1e-12);
            FrequencyGroup {
                period,
                starts,
                crossings,
            }
        })
        .collect();
    groups.sort_by(|a, b| b.period.total_cmp(&a.period));
    groups.truncate(MAX_GROUPS);
    Ok(groups)
}

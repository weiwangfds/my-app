//! Offline one-sided FFT spectrum over chunked `.wfm` ranges.
//!
//! Window functions, amplitude normalization and harmonic/THD extraction follow
//! `hantek-oscilloscope`'s `h6022-dsp/src/spectrum.rs` (Apache-2.0), adapted to
//! read arbitrary ranges from disk and average up to 16 segments for long spans.

use std::f64::consts::PI;

use rustfft::FftPlanner;
use rustfft::num_complex::Complex;

use super::WaveFile;

const MAX_FFT_POINTS: usize = 65_536;
const MAX_SEGMENTS: usize = 16;
const HARMONICS: usize = 5;

/// Window cosine-series coefficients `a0..` where
/// `w(i) = a0 - a1 cos(θ) + a2 cos(2θ) - ...`.
const RECTANGULAR: &[f64] = &[1.0];
const HANN: &[f64] = &[0.5, 0.5];
const HAMMING: &[f64] = &[0.54, 0.46];
const BLACKMAN_HARRIS: &[f64] = &[0.35875, 0.48829, 0.14128, 0.01168];
const FLAT_TOP: &[f64] = &[
    0.21557895, 0.41663158, 0.277263158, 0.083578947, 0.006947368,
];

fn window_coefficients(window: u8, n: usize) -> Vec<f64> {
    let coeffs = match window {
        0 => RECTANGULAR,
        1 => HANN,
        2 => HAMMING,
        3 => BLACKMAN_HARRIS,
        _ => FLAT_TOP,
    };
    (0..n)
        .map(|i| {
            let theta = 2.0 * PI * i as f64 / n as f64;
            coeffs
                .iter()
                .enumerate()
                .map(|(k, &ak)| {
                    let sign = if k % 2 == 0 { 1.0 } else { -1.0 };
                    sign * ak * (k as f64 * theta).cos()
                })
                .sum()
        })
        .collect()
}

fn read_samples(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    len: usize,
) -> Result<Vec<f32>, String> {
    let chunk_rows = wave.header.chunk_rows as usize;
    let rows = wave.header.rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let end = start.saturating_add(len).min(rows);
    let mut out = Vec::with_capacity(len);
    let mut pos = start;
    while pos < end && out.len() < len {
        let ci = pos / chunk_rows;
        let chunk_start = ci * chunk_rows;
        let Some(chunk) = wave.chunks.get(ci).copied() else {
            break;
        };
        let local = pos - chunk_start;
        if local >= chunk.rows as usize {
            break;
        }
        let take = (end - pos)
            .min(chunk.rows as usize - local)
            .min(len - out.len());
        if take == 0 {
            break;
        }
        let vals = wave.channel_values(ci, channel, local, local + take)?;
        let got = vals.len().min(take);
        out.extend_from_slice(&vals[..got]);
        pos += got;
        if got == 0 {
            break;
        }
    }
    out.resize(len, f32::NAN);
    Ok(out)
}

/// Returns `[bin_hz, thd_percent, fundamental_hz, fundamental_dbv, ...dBV_bins]`.
pub(super) fn compute(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
    window: u8,
) -> Result<Vec<f64>, String> {
    let total = end.saturating_sub(start);
    if total < 2 {
        return Ok(Vec::new());
    }
    let step = wave.header.step;
    if !(step > 0.0) || !step.is_finite() {
        return Ok(Vec::new());
    }
    let sample_rate = 1_000_000.0 / step;
    let n_limit = total.min(MAX_FFT_POINTS);
    let n = 1usize << (usize::BITS - 1 - n_limit.leading_zeros());
    if n < 2 {
        return Ok(Vec::new());
    }
    let coefficients = window_coefficients(window, n);
    let coherent_gain = coefficients.iter().sum::<f64>() / n as f64;
    let gain = if coherent_gain.abs() > 1e-12 {
        coherent_gain
    } else {
        1.0
    };
    let segment_count = if total <= n {
        1
    } else {
        (total / n).min(MAX_SEGMENTS)
    };
    let half = n / 2;
    let mut power = vec![0.0f64; half + 1];
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(n);
    let mut processed = 0usize;
    for segment in 0..segment_count {
        let offset = if segment_count > 1 {
            (((total - n) as u64 * segment as u64) / (segment_count - 1) as u64) as usize
        } else {
            (total - n) / 2
        };
        let samples = read_samples(wave, channel, start + offset, n)?;
        let mut sum = 0.0f64;
        let mut count = 0usize;
        for &value in &samples {
            if value.is_finite() {
                sum += f64::from(value);
                count += 1;
            }
        }
        if count == 0 {
            continue;
        }
        let mean = sum / count as f64;
        let mut buffer: Vec<Complex<f32>> = samples
            .iter()
            .enumerate()
            .map(|(i, &value)| {
                let centered = if value.is_finite() {
                    (f64::from(value) - mean) * coefficients[i]
                } else {
                    0.0
                };
                Complex::new(centered as f32, 0.0)
            })
            .collect();
        fft.process(&mut buffer);
        let scale = 1.0 / (n as f64 * gain);
        for k in 0..=half {
            let magnitude = buffer[k].norm() as f64 * scale;
            let rms_amplitude = if k == 0 || k == half {
                magnitude
            } else {
                magnitude * std::f64::consts::SQRT_2
            };
            power[k] += rms_amplitude * rms_amplitude;
        }
        processed += 1;
    }
    if processed == 0 {
        return Ok(Vec::new());
    }
    let vrms: Vec<f64> = power
        .iter()
        .map(|value| (value / processed as f64).max(0.0).sqrt())
        .collect();
    let bin_hz = sample_rate / n as f64;
    let dbv: Vec<f64> = vrms
        .iter()
        .map(|&value| (20.0 * value.max(1e-10).log10()).max(-200.0))
        .collect();

    let mut peak_bin = 0usize;
    let mut peak_value = 0.0f64;
    for (k, &value) in vrms.iter().enumerate().skip(1) {
        if value > peak_value {
            peak_value = value;
            peak_bin = k;
        }
    }
    let mut fundamental_hz = f64::NAN;
    let mut fundamental_dbv = f64::NAN;
    let mut thd_pct = f64::NAN;
    if peak_bin >= 1 && peak_value > 0.0 {
        let mut offset = 0.0f64;
        if peak_bin + 1 < vrms.len() {
            let y0 = vrms[peak_bin - 1];
            let y1 = vrms[peak_bin];
            let y2 = vrms[peak_bin + 1];
            let denominator = y0 - 2.0 * y1 + y2;
            if denominator.abs() > f64::EPSILON {
                offset = (0.5 * (y0 - y2) / denominator).clamp(-0.5, 0.5);
            }
        }
        fundamental_hz = (peak_bin as f64 + offset) * bin_hz;
        fundamental_dbv = dbv[peak_bin];
        let mut harmonic_power = 0.0f64;
        let mut found_harmonic = false;
        for harmonic in 2..=HARMONICS {
            let target = (peak_bin as f64 * harmonic as f64).round() as usize;
            if target > half {
                break;
            }
            let from = target.saturating_sub(2).max(1);
            let to = (target + 2).min(half);
            let mut best = 0.0f64;
            for &value in &vrms[from..=to] {
                if value > best {
                    best = value;
                }
            }
            if best > 0.0 {
                harmonic_power += best * best;
                found_harmonic = true;
            }
        }
        thd_pct = if found_harmonic {
            harmonic_power.sqrt() / peak_value * 100.0
        } else {
            0.0
        };
    }

    let mut out = Vec::with_capacity(4 + dbv.len());
    out.push(bin_hz);
    out.push(thd_pct);
    out.push(fundamental_hz);
    out.push(fundamental_dbv);
    out.extend(dbv);
    Ok(out)
}

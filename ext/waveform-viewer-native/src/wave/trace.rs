//! M4 SVG path generation for raw windows and precomputed pyramid levels.

use std::io::{Read, Seek, SeekFrom, Write};

use super::format::{get_f32, get_f64};
use super::{WaveFile, BUCKET_BYTES, BUCKET_TILE, PYRAMID_BASE};
// ---------------------------------------------------------------------------
// SVG path helpers (M4-style min/max/first/last)
// ---------------------------------------------------------------------------

const DIGITS2: &[u8; 200] = b"\
0001020304050607080910111213141516171819202122232425262728293031323334353637383940414243444546474849\
5051525354555657585960616263646566676869707172737475767778798081828384858687888990919293949596979899";

#[inline]
fn js_round(v: f64) -> f64 {
    let f = v.floor();
    if v - f >= 0.5 { f + 1.0 } else { f }
}

#[inline]
fn r1(v: f64) -> f64 {
    js_round(v * 10.0) / 10.0
}

#[inline]
fn push_u64(d: &mut Vec<u8>, mut u: u64) {
    let (mut buf, mut i) = ([0u8; 20], 20);
    while u >= 100 {
        let p = (u % 100) as usize * 2;
        u /= 100;
        i -= 2;
        buf[i..i + 2].copy_from_slice(&DIGITS2[p..p + 2]);
    }
    if u >= 10 {
        i -= 2;
        buf[i..i + 2].copy_from_slice(&DIGITS2[u as usize * 2..u as usize * 2 + 2]);
    } else {
        i -= 1;
        buf[i] = b'0' + u as u8;
    }
    d.extend_from_slice(&buf[i..]);
}

#[inline]
fn push_num(d: &mut Vec<u8>, v: f64) {
    let av = v.abs();
    if v == v.trunc() && av < 1e15 {
        if v < 0.0 {
            d.push(b'-');
        }
        push_u64(d, av as u64);
        return;
    }
    let t10 = (av * 10.0).round();
    if t10 < 1e14 && t10 / 10.0 == av {
        if v < 0.0 {
            d.push(b'-');
        }
        let u = t10 as u64;
        push_u64(d, u / 10);
        d.extend_from_slice(&[b'.', b'0' + (u % 10) as u8]);
    } else {
        let _ = write!(d, "{v}");
    }
}

struct PathWriter {
    d: Vec<u8>,
    open: bool,
}

impl PathWriter {
    fn new(cap: usize) -> Self {
        Self {
            d: Vec::with_capacity(cap),
            open: false,
        }
    }

    #[inline]
    fn point(&mut self, px: f64, py: f64) {
        self.d.push(if self.open { b'L' } else { b'M' });
        push_num(&mut self.d, px);
        self.d.push(b' ');
        push_num(&mut self.d, py);
        self.open = true;
    }

    #[inline]
    fn vline(&mut self, py: f64) {
        self.d.push(b'V');
        push_num(&mut self.d, py);
    }

    #[inline]
    fn gap(&mut self) {
        self.open = false;
    }

    fn finish(self) -> String {
        // SAFETY: only ASCII commands/digits and UTF-8 `write!` output are appended.
        unsafe { String::from_utf8_unchecked(self.d) }
    }
}

impl WaveFile {
    pub(super) fn raw_trace(
        &mut self,
        channel: usize,
        x0: f64,
        x1: f64,
        y0: f64,
        y1: f64,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
        start: usize,
        end: usize,
    ) -> Result<String, String> {
        let kx = width / (x1 - x0);
        let ky = if y1 == y0 { 0.0 } else { height / (y1 - y0) };
        let bottom = top + height;
        let mid_y = r1(top + height / 2.0);
        let py_of = |value: f64| {
            if ky == 0.0 {
                mid_y
            } else {
                r1(bottom - (value - y0) * ky)
            }
        };
        let mut writer = PathWriter::new((end - start).min(65_536) * 24);
        let chunk_rows = self.header.chunk_rows as usize;
        let mut pos = start;
        while pos < end {
            let ci = pos / chunk_rows;
            let local_start = pos - ci * chunk_rows;
            let chunk = *self
                .chunks
                .get(ci)
                .ok_or_else(|| "数据块索引越界".to_owned())?;
            let chunk_end = (ci + 1) * chunk_rows;
            let stop = end.min(chunk_end);
            let count = stop - pos;
            let rows = chunk.rows as usize;
            let has_cached = self.time_cache.find(&ci).is_some()
                && self.value_cache.find(&ci).is_some();
            if has_cached {
                let times = self.time_cache.find(&ci).unwrap();
                let values = self.value_cache.find(&ci).unwrap();
                let base = channel * rows + local_start;
                for i in 0..count {
                    let time = times
                        .get(local_start + i)
                        .copied()
                        .unwrap_or(f64::NAN);
                    let value = values
                        .get(base + i)
                        .copied()
                        .map(f64::from)
                        .unwrap_or(f64::NAN);
                    if !time.is_finite() || !value.is_finite() {
                        writer.gap();
                        continue;
                    }
                    let px = r1(left + (time - x0) * kx);
                    writer.point(px, py_of(value));
                }
            } else {
                let file = self.opened_file()?;
                let mut time_buf = vec![0u8; count * 8];
                file.seek(SeekFrom::Start(chunk.offset + (local_start * 8) as u64))
                    .map_err(|e| e.to_string())?;
                file.read_exact(&mut time_buf).map_err(|e| e.to_string())?;
                let value_offset = chunk.offset
                    + chunk.rows as u64 * 8
                    + (channel as u64 * chunk.rows as u64 + local_start as u64) * 4;
                let mut value_buf = vec![0u8; count * 4];
                file.seek(SeekFrom::Start(value_offset))
                    .map_err(|e| e.to_string())?;
                file.read_exact(&mut value_buf).map_err(|e| e.to_string())?;
                let times: Vec<f64> = time_buf
                    .chunks_exact(8)
                    .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
                    .collect();
                let values: Vec<f32> = value_buf
                    .chunks_exact(4)
                    .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
                    .collect();
                for i in 0..count {
                    let time = times[i];
                    let value = f64::from(values[i]);
                    if !time.is_finite() || !value.is_finite() {
                        writer.gap();
                        continue;
                    }
                    let px = r1(left + (time - x0) * kx);
                    writer.point(px, py_of(value));
                }
            }
            pos = stop;
        }
        Ok(writer.finish())
    }

    pub(super) fn pyramid_window(
        &self,
        start: usize,
        end: usize,
        cols: usize,
    ) -> Option<(usize, usize, usize, usize)> {
        let levels = self.header.pyramid_levels as usize;
        if levels == 0 || start >= end {
            return None;
        }
        let mut best: Option<(usize, usize, usize, usize)> = None;
        let mut best_score = f64::INFINITY;
        for level in 0..levels {
            let Some(span) = PYRAMID_BASE.checked_pow((level + 1) as u32) else {
                continue;
            };
            let b0 = start / span;
            let b1 = end.div_ceil(span).min(self.header.level_counts[level] as usize);
            if b1 <= b0 {
                continue;
            }
            let count = b1 - b0;
            let score = (count as f64 / cols as f64).ln().abs();
            if score < best_score {
                best_score = score;
                best = Some((level, b0, b1, count));
            }
        }
        best
    }

    pub(super) fn pyramid_trace(
        &mut self,
        channel: usize,
        x0: f64,
        x1: f64,
        y0: f64,
        y1: f64,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
        start: usize,
        end: usize,
        cols: usize,
    ) -> Result<String, String> {
        let Some((level, b0, b1, count)) = self.pyramid_window(start, end, cols) else {
            return Ok(String::new());
        };
        let kx = width / (x1 - x0);
        let ky = if y1 == y0 { 0.0 } else { height / (y1 - y0) };
        let bottom = top + height;
        let mid_y = r1(top + height / 2.0);
        let py_of = |value: f64| {
            if ky == 0.0 {
                mid_y
            } else {
                r1(bottom - (value - y0) * ky)
            }
        };
        let mut writer = PathWriter::new(count.min(65_536) * 24);
        let mut bucket = b0;
        while bucket < b1 {
            let tile = bucket / BUCKET_TILE;
            self.ensure_tile(level, tile)?;
            let tile_first = tile * BUCKET_TILE;
            let tile_last = (tile_first + BUCKET_TILE).min(b1);
            let from = (bucket - tile_first) * BUCKET_BYTES;
            let to = (tile_last - tile_first) * BUCKET_BYTES;
            let Some(buf) = self.tile_cache.find(&(level, tile)) else {
                bucket = tile_last;
                continue;
            };
            for record in buf[from..to].chunks_exact(BUCKET_BYTES) {
                let time = get_f64(record, 0);
                let at = 8 + channel * 16;
                let first = get_f32(record, at);
                let min = get_f32(record, at + 4);
                let max = get_f32(record, at + 8);
                let last = get_f32(record, at + 12);
                if !time.is_finite() || !min.is_finite() || !max.is_finite() {
                    writer.gap();
                    continue;
                }
                let px = r1(left + (time - x0) * kx);
                let yf = py_of(f64::from(if first.is_nan() { min } else { first }));
                let yl = py_of(f64::from(min));
                let yh = py_of(f64::from(max));
                let ye = py_of(f64::from(if last.is_nan() { max } else { last }));
                writer.point(px, yf);
                if yl != yh {
                    if yf != yl {
                        writer.vline(yl);
                    }
                    writer.vline(yh);
                    if ye != yh {
                        writer.vline(ye);
                    }
                } else if ye != yf {
                    writer.vline(ye);
                }
            }
            bucket = tile_last;
        }
        Ok(writer.finish())
    }
}

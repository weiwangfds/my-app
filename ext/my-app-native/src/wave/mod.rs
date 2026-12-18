//! Disk-backed waveform storage: streaming CSV -> `.wfm` chunks + min/max/M4
//! pyramid, and windowed queries for the viewer.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use nsh_core::prelude::*;

mod format;
mod ingest;
mod trace;
#[cfg(test)]
mod tests;

use format::{get_f32, ChunkInfo, Header};
pub(crate) use format::open_wave;
pub(crate) use ingest::convert_csv_file;

pub const CHANNELS: usize = 7;
pub const CHUNK_ROWS: usize = 65_536;
pub const PYRAMID_BASE: usize = 16;
pub const MAX_LEVELS: usize = 12;
pub(crate) const HEADER_SIZE: usize = 1024;
pub(crate) const MAGIC: &[u8; 8] = b"NSHWAVE1";
pub(crate) const VERSION: u32 = 1;
pub(crate) const CHUNK_INDEX_ENTRY: usize = 32;
pub(crate) const BUCKET_BYTES: usize = 8 + CHANNELS * 4 * 4; // time_first + 7 × (first, min, max, last)
/// Disk-backed waveform reader. Processing and queries stay in Rust.
#[class]
pub struct WaveFile {
    path: String,
    file: Option<File>,
    header: Header,
    chunks: Vec<ChunkInfo>,
    cached_times: Option<(usize, Vec<f64>)>,
    cached_buckets: Option<(usize, usize, usize, Vec<u8>)>,
}

impl WaveFile {
    fn ready(&self) -> bool {
        self.file.is_some()
    }

    fn opened_file(&mut self) -> Result<&mut File, String> {
        self.file
            .as_mut()
            .ok_or_else(|| "波形文件尚未打开".to_owned())
    }

    fn ensure_time_chunk(&mut self, ci: usize) -> Result<(), String> {
        if let Some((cached, _)) = &self.cached_times {
            if *cached == ci {
                return Ok(());
            }
        }
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "时间块索引越界".to_owned())?;
        let mut buf = vec![0u8; chunk.rows as usize * 8];
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(chunk.offset))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        let values: Vec<f64> = buf
            .chunks_exact(8)
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
            .collect();
        self.cached_times = Some((ci, values));
        Ok(())
    }

    fn time_at(&mut self, index: usize) -> Result<f64, String> {
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 || index >= self.header.rows as usize {
            return Ok(f64::NAN);
        }
        let ci = index / chunk_rows;
        let local = index % chunk_rows;
        self.ensure_time_chunk(ci)?;
        let values = self.cached_times.as_ref().map(|(_, v)| v).unwrap();
        Ok(values.get(local).copied().unwrap_or(f64::NAN))
    }

    fn value_at(&mut self, channel: usize, index: usize) -> Result<f64, String> {
        if channel >= CHANNELS || index >= self.header.rows as usize {
            return Ok(f64::NAN);
        }
        let chunk_rows = self.header.chunk_rows as usize;
        let ci = index / chunk_rows;
        let local = index - ci * chunk_rows;
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "数据块索引越界".to_owned())?;
        if local >= chunk.rows as usize {
            return Ok(f64::NAN);
        }
        let offset = chunk.offset
            + chunk.rows as u64 * 8
            + (channel as u64 * chunk.rows as u64 + local as u64) * 4;
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        let mut buf = [0u8; 4];
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        Ok(f64::from(f32::from_le_bytes(buf)))
    }

    fn bound_index(&mut self, x: f64, upper: bool) -> Result<usize, String> {
        let n = self.header.rows as usize;
        if n == 0 || x.is_nan() {
            return Ok(0);
        }
        let chunk_rows = self.header.chunk_rows as usize;
        if let Some(first) = self
            .chunks
            .first()
            .and_then(|c| c.first_time.is_finite().then_some(c.first_time))
        {
            if x < first || (!upper && x == first) {
                return Ok(0);
            }
        }
        if let Some(last) = self
            .chunks
            .last()
            .and_then(|c| c.last_time.is_finite().then_some(c.last_time))
        {
            if x > last || (upper && x == last) {
                return Ok(n);
            }
        }
        let mut lo = 0usize;
        let mut hi = self.chunks.len();
        while lo < hi {
            let mid = (lo + hi) / 2;
            let last = self.chunks[mid].last_time;
            let before = if upper {
                last.is_finite() && last <= x
            } else {
                last.is_finite() && last < x
            };
            if before {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo >= self.chunks.len() {
            return Ok(n);
        }
        let start = lo * chunk_rows;
        let clean = self.chunks[lo].clean_times;
        self.ensure_time_chunk(lo)?;
        let values = self.cached_times.as_ref().map(|(_, v)| v).unwrap();
        let local = if !clean {
            let mut i = 0usize;
            while i < values.len() {
                let v = values[i];
                if v.is_finite() {
                    if (upper && v > x) || (!upper && v >= x) {
                        break;
                    }
                }
                i += 1;
            }
            i
        } else if upper {
            values.partition_point(|&v| v <= x)
        } else {
            values.partition_point(|&v| v < x)
        };
        Ok((start + local).min(n))
    }

    fn bucket_minmax(
        &mut self,
        level: usize,
        bucket: usize,
        channel: usize,
    ) -> Result<(f32, f32), String> {
        if level >= MAX_LEVELS || channel >= CHANNELS {
            return Ok((f32::INFINITY, f32::NEG_INFINITY));
        }
        let offset = self.header.level_offsets[level]
            + (bucket as u64) * BUCKET_BYTES as u64
            + 12
            + (channel as u64) * 16;
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        let mut buf = [0u8; 8];
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        Ok((get_f32(&buf, 0), get_f32(&buf, 4)))
    }

    fn minmax_index_range(
        &mut self,
        channel: usize,
        start: usize,
        end: usize,
    ) -> Result<(f64, f64), String> {
        let n = self.header.rows as usize;
        let mut pos = start.min(n);
        let end = end.min(n);
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        if pos >= end || channel >= CHANNELS {
            return Ok((lo, hi));
        }
        let scan_raw = |this: &mut Self, p: usize, lo: &mut f64, hi: &mut f64| -> Result<(), String> {
            let value = this.value_at(channel, p)?;
            if value.is_finite() {
                if value < *lo {
                    *lo = value;
                }
                if value > *hi {
                    *hi = value;
                }
            }
            Ok(())
        };
        while pos < end && pos % PYRAMID_BASE != 0 {
            scan_raw(self, pos, &mut lo, &mut hi)?;
            pos += 1;
        }
        let levels = self.header.pyramid_levels as usize;
        while pos < end {
            let remaining = end - pos;
            let mut chosen: Option<(usize, usize, usize)> = None;
            for level in (0..levels).rev() {
                let Some(span) = PYRAMID_BASE.checked_pow((level + 1) as u32) else {
                    continue;
                };
                if span <= remaining && pos % span == 0 {
                    let bucket = pos / span;
                    if bucket < self.header.level_counts[level] as usize {
                        chosen = Some((level, bucket, span));
                        break;
                    }
                }
            }
            if let Some((level, bucket, span)) = chosen {
                let (a, b) = self.bucket_minmax(level, bucket, channel)?;
                if a.is_finite() && a < lo as f32 {
                    lo = f64::from(a);
                }
                if b.is_finite() && b > hi as f32 {
                    hi = f64::from(b);
                }
                pos += span;
            } else {
                scan_raw(self, pos, &mut lo, &mut hi)?;
                pos += 1;
            }
        }
        Ok((lo, hi))
    }
}

#[class]
impl WaveFile {
    /// Creates a reader for `path` (no I/O until `open`).
    pub fn new(path: String) -> Self {
        Self {
            path,
            file: None,
            header: Header::default(),
            chunks: Vec::new(),
            cached_times: None,
            cached_buckets: None,
        }
    }

    /// Opens the `.wfm` intermediate file and loads its index off the UI thread.
    pub async fn open(this: Instance<Self>) -> Result<Vec<f64>, String> {
        let path = this.with(|wave| wave.path.clone());
        let opened = blocking(move || open_wave(&path))
            .await
            .map_err(|error| error.to_string())??;
        let meta = opened.header.meta_vec();
        this.with_mut(|wave| {
            wave.file = Some(opened.file);
            wave.header = opened.header;
            wave.chunks = opened.chunks;
            wave.cached_times = None;
            wave.cached_buckets = None;
        });
        Ok(meta)
    }

    /// Number of rows in the waveform.
    pub fn length(&self) -> f64 {
        self.header.rows as f64
    }

    /// Lower bound sample index for time `x` (microseconds).
    pub fn lower_bound(&mut self, x: f64) -> f64 {
        if !self.ready() {
            return 0.0;
        }
        self.bound_index(x, false).map(|v| v as f64).unwrap_or(0.0)
    }

    /// Upper bound sample index for time `x` (microseconds).
    pub fn upper_bound(&mut self, x: f64) -> f64 {
        if !self.ready() {
            return 0.0;
        }
        self.bound_index(x, true)
            .map(|v| v as f64)
            .unwrap_or(self.header.rows as f64)
    }

    /// Nearest sample index for time `x`, or -1.
    pub fn nearest(&mut self, x: f64) -> f64 {
        let n = self.header.rows as usize;
        if !self.ready() || n == 0 || x.is_nan() {
            return if n == 0 { -1.0 } else { 0.0 };
        }
        let i = self.bound_index(x, false).unwrap_or(0);
        if i <= 0 {
            return 0.0;
        }
        if i >= n {
            return (n - 1) as f64;
        }
        let left = self.time_at(i - 1).unwrap_or(f64::NAN);
        let right = self.time_at(i).unwrap_or(f64::NAN);
        if !left.is_finite() || !right.is_finite() {
            return (i - 1) as f64;
        }
        if x - left <= right - x {
            (i - 1) as f64
        } else {
            i as f64
        }
    }

    /// Raw value at sample index `i` for channel `s`.
    pub fn y(&mut self, s: f64, i: f64) -> f64 {
        if !self.ready() || !s.is_finite() || !i.is_finite() || i < 0.0 {
            return f64::NAN;
        }
        self.value_at(s as usize, i as usize).unwrap_or(f64::NAN)
    }

    /// Exact min/max for `channel` over sample indices `[i0, i1)`.
    pub fn extent(&mut self, channel: f64, i0: f64, i1: f64) -> Vec<f64> {
        if !self.ready()
            || !channel.is_finite()
            || !i0.is_finite()
            || !i1.is_finite()
            || channel < 0.0
            || i0 < 0.0
            || i1 < 0.0
        {
            return vec![f64::INFINITY, f64::NEG_INFINITY];
        }
        match self.minmax_index_range(channel as usize, i0 as usize, i1 as usize) {
            Ok((lo, hi)) => vec![lo, hi],
            Err(_) => vec![f64::INFINITY, f64::NEG_INFINITY],
        }
    }

    /// Interpolated channel value at `time` (microseconds), matching the old viewer.
    pub fn sample(&mut self, channel: f64, time: f64) -> f64 {
        let n = self.header.rows as usize;
        if !self.ready() || !channel.is_finite() || channel < 0.0 || n == 0 || time.is_nan() {
            return f64::NAN;
        }
        let s = channel as usize;
        if s >= CHANNELS {
            return f64::NAN;
        }
        let i = self.bound_index(time, false).unwrap_or(0);
        if i <= 0 {
            return self.value_at(s, 0).unwrap_or(f64::NAN);
        }
        if i >= n {
            return self.value_at(s, n - 1).unwrap_or(f64::NAN);
        }
        let xa = self.time_at(i - 1).unwrap_or(f64::NAN);
        let xb = self.time_at(i).unwrap_or(f64::NAN);
        let ya = self.value_at(s, i - 1).unwrap_or(f64::NAN);
        let yb = self.value_at(s, i).unwrap_or(f64::NAN);
        if !ya.is_finite() || !yb.is_finite() || !(xb > xa) {
            return f64::NAN;
        }
        ya + (yb - ya) * ((time - xa) / (xb - xa))
    }

    /// SVG path for one channel in a view window.
    /// `opts = [x0, x1, y0, y1, left, top, width, height, density]`
    pub fn trace(&mut self, channel: f64, opts: Vec<f64>) -> Result<String, String> {
        if !self.ready() {
            return Ok(String::new());
        }
        if opts.len() < 9 || !channel.is_finite() || channel < 0.0 {
            return Err("trace options are invalid".into());
        }
        let s = channel as usize;
        if s >= CHANNELS {
            return Err("channel out of range".into());
        }
        let (x0, x1, y0, y1, left, top, width, height) = (
            opts[0], opts[1], opts[2], opts[3], opts[4], opts[5], opts[6], opts[7],
        );
        if ![
            x0, x1, y0, y1, left, top, width, height,
        ]
        .iter()
        .all(|v| v.is_finite())
            || !(x1 > x0)
            || !(width > 0.0)
            || !(height > 0.0)
        {
            return Ok(String::new());
        }
        if self.header.rows == 0 {
            return Ok(String::new());
        }
        let density = if opts[8].is_finite() && opts[8] > 0.0 {
            opts[8]
        } else {
            1.0
        };
        let cols = ((width * density).ceil() as usize).max(1);
        let i0 = self
            .bound_index(x0, false)
            .unwrap_or(0)
            .saturating_sub(1);
        let i1 = (self
            .bound_index(x1, true)
            .unwrap_or(self.header.rows as usize)
            + 1)
            .min(self.header.rows as usize);
        if i1 <= i0 {
            return Ok(String::new());
        }
        if i1 - i0 <= cols.saturating_mul(2) {
            self.raw_trace(s, x0, x1, y0, y1, left, top, width, height, i0, i1)
        } else {
            self.pyramid_trace(s, x0, x1, y0, y1, left, top, width, height, i0, i1, cols)
        }
    }
}

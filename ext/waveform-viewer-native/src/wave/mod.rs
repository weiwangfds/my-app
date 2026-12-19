//! Disk-backed waveform storage: streaming CSV -> `.wfm` chunks + min/max/M4
//! pyramid, and windowed queries for the viewer.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::sync::{LazyLock, Mutex};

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

static CONVERT_PROGRESS: LazyLock<Mutex<HashMap<String, f64>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn progress_map() -> &'static Mutex<HashMap<String, f64>> {
    &CONVERT_PROGRESS
}

pub(crate) fn set_convert_progress(dest_path: &str, value: f64) {
    if let Ok(mut map) = progress_map().lock() {
        map.insert(dest_path.to_owned(), value.clamp(0.0, 1.0));
    }
}

/// Current conversion progress for a destination `.wfm` path, from 0 to 1.
pub fn convert_progress(dest_path: String) -> f64 {
    progress_map()
        .lock()
        .ok()
        .and_then(|map| map.get(&dest_path).copied())
        .unwrap_or(0.0)
}
// Capped below 3 GiB total app memory: ~1.5 GiB values + ~128 MiB times + ~120 MiB tiles.
const TIME_CHUNK_CACHE: usize = 256;
const VALUE_CACHE_BUDGET_BYTES: usize = 1536 * 1024 * 1024;
const BUCKET_TILE: usize = 256;
const BUCKET_TILE_CACHE: usize = 4096;
const RAW_COLUMN_LIMIT: usize = CHUNK_ROWS * 3;
const STATS_SAMPLE_LIMIT: usize = 262_144;
const STATS_WINDOW_SAMPLES: usize = 8_192;
const STATS_WINDOWS: usize = STATS_SAMPLE_LIMIT / STATS_WINDOW_SAMPLES;

struct LruCache<K, V> {
    entries: Vec<(K, V)>,
    cap: usize,
}

impl<K: PartialEq, V> LruCache<K, V> {
    fn new(cap: usize) -> Self {
        Self {
            entries: Vec::with_capacity(cap),
            cap,
        }
    }

    fn find(&self, key: &K) -> Option<&V> {
        self.entries
            .iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    fn put(&mut self, key: K, value: V) {
        if let Some(index) = self.entries.iter().position(|(k, _)| k == &key) {
            self.entries.remove(index);
        } else if self.entries.len() >= self.cap && self.cap > 0 {
            self.entries.remove(0);
        }
        self.entries.push((key, value));
    }
}

struct ValueChunkCache {
    entries: Vec<(usize, Vec<f32>)>,
    bytes: usize,
    budget: usize,
}

impl ValueChunkCache {
    fn new(budget: usize) -> Self {
        Self {
            entries: Vec::new(),
            bytes: 0,
            budget,
        }
    }

    fn find(&self, key: &usize) -> Option<&Vec<f32>> {
        self.entries
            .iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    fn put(&mut self, key: usize, value: Vec<f32>) {
        let size = value.len() * std::mem::size_of::<f32>();
        if size > self.budget {
            return;
        }
        if let Some(index) = self.entries.iter().position(|(ci, _)| *ci == key) {
            let (_, old) = self.entries.remove(index);
            self.bytes = self.bytes.saturating_sub(old.len() * std::mem::size_of::<f32>());
        }
        while self.bytes + size > self.budget && !self.entries.is_empty() {
            let (_, old) = self.entries.remove(0);
            self.bytes = self.bytes.saturating_sub(old.len() * std::mem::size_of::<f32>());
        }
        self.bytes += size;
        self.entries.push((key, value));
    }
}

#[derive(Default)]
struct PrefetchData {
    times: Vec<(usize, Vec<f64>)>,
    values: Vec<(usize, Vec<f32>)>,
    tiles: Vec<((usize, usize), Vec<u8>)>,
}

/// Disk-backed waveform reader. Processing and queries stay in Rust.
#[class]
pub struct WaveFile {
    path: String,
    file: Option<File>,
    header: Header,
    chunks: Vec<ChunkInfo>,
    time_cache: LruCache<usize, Vec<f64>>,
    value_cache: ValueChunkCache,
    tile_cache: LruCache<(usize, usize), Vec<u8>>,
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
        if self.time_cache.find(&ci).is_some() {
            return Ok(());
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
        self.time_cache.put(ci, values);
        Ok(())
    }

    fn ensure_value_chunk(&mut self, ci: usize) -> Result<(), String> {
        if self.value_cache.find(&ci).is_some() {
            return Ok(());
        }
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "数据块索引越界".to_owned())?;
        let count = chunk.rows as usize * CHANNELS;
        let mut buf = vec![0u8; count * 4];
        let offset = chunk.offset + chunk.rows as u64 * 8;
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        let values: Vec<f32> = buf
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        self.value_cache.put(ci, values);
        Ok(())
    }

    fn ensure_tile(&mut self, level: usize, tile: usize) -> Result<(), String> {
        if self.tile_cache.find(&(level, tile)).is_some() {
            return Ok(());
        }
        let total = self.header.level_counts.get(level).copied().unwrap_or(0) as usize;
        let first = tile * BUCKET_TILE;
        if first >= total {
            return Ok(());
        }
        let count = (total - first).min(BUCKET_TILE);
        let offset = self.header.level_offsets[level] + (first as u64) * BUCKET_BYTES as u64;
        let mut buf = vec![0u8; count * BUCKET_BYTES];
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        self.tile_cache.put((level, tile), buf);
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
        let values = self.time_cache.find(&ci).unwrap();
        Ok(values.get(local).copied().unwrap_or(f64::NAN))
    }

    fn value_at(&mut self, channel: usize, index: usize) -> Result<f64, String> {
        if channel >= CHANNELS || index >= self.header.rows as usize {
            return Ok(f64::NAN);
        }
        let chunk_rows = self.header.chunk_rows as usize;
        let ci = index / chunk_rows;
        let local = index - ci * chunk_rows;
        if let Some(values) = self.value_cache.find(&ci) {
            let rows = self.chunks[ci].rows as usize;
            let value = values
                .get(channel * rows + local)
                .copied()
                .unwrap_or(f32::NAN);
            return Ok(if value.is_finite() {
                f64::from(value)
            } else {
                f64::NAN
            });
        }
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
        let values = self.time_cache.find(&lo).unwrap();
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
        let tile = bucket / BUCKET_TILE;
        self.ensure_tile(level, tile)?;
        let Some(buf) = self.tile_cache.find(&(level, tile)) else {
            return Ok((f32::INFINITY, f32::NEG_INFINITY));
        };
        let offset = (bucket - tile * BUCKET_TILE) * BUCKET_BYTES + 12 + channel * 16;
        if offset + 8 > buf.len() {
            return Ok((f32::INFINITY, f32::NEG_INFINITY));
        }
        Ok((get_f32(buf, offset), get_f32(buf, offset + 4)))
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

    fn channel_values(
        &mut self,
        ci: usize,
        channel: usize,
        start: usize,
        end: usize,
    ) -> Result<Vec<f32>, String> {
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "数据块索引越界".to_owned())?;
        let rows = chunk.rows as usize;
        let start = start.min(rows);
        let end = end.min(rows);
        if end <= start || channel >= CHANNELS {
            return Ok(Vec::new());
        }
        if let Some(values) = self.value_cache.find(&ci) {
            let offset = channel * rows;
            return Ok(values
                .get(offset + start..offset + end)
                .map(|slice| slice.to_vec())
                .unwrap_or_default());
        }
        let count = end - start;
        let offset = chunk.offset
            + chunk.rows as u64 * 8
            + (channel as u64 * chunk.rows as u64 + start as u64) * 4;
        let mut buf = vec![0u8; count * 4];
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        Ok(buf
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect())
    }

    fn time_values(
        &mut self,
        ci: usize,
        start: usize,
        end: usize,
    ) -> Result<Vec<f64>, String> {
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "数据块索引越界".to_owned())?;
        let rows = chunk.rows as usize;
        let start = start.min(rows);
        let end = end.min(rows);
        if end <= start {
            return Ok(Vec::new());
        }
        if self.time_cache.find(&ci).is_some() {
            let times = self.time_cache.find(&ci).unwrap();
            return Ok(times
                .get(start..end)
                .map(|slice| slice.to_vec())
                .unwrap_or_default());
        }
        let count = end - start;
        let mut buf = vec![0u8; count * 8];
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(chunk.offset + (start as u64) * 8))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        Ok(buf
            .chunks_exact(8)
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
            .collect())
    }

    fn stats_large_channel(
        &mut self,
        channel: usize,
        start: usize,
        end: usize,
    ) -> Result<[f64; 7], String> {
        let total = end.saturating_sub(start);
        if total == 0 {
            return Ok([f64::NAN; 7]);
        }
        let (lo, hi) = self.minmax_index_range(channel, start, end)?;
        if !lo.is_finite() || !hi.is_finite() {
            return Ok([f64::NAN; 7]);
        }
        let spread = hi - lo;
        let threshold = (lo + hi) / 2.0;
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 || self.chunks.is_empty() {
            return Ok([f64::NAN; 7]);
        }
        let window_len = STATS_WINDOW_SAMPLES.min(total);
        let slots = STATS_WINDOWS.max(1);
        let denom = (slots - 1).max(1) as u64;
        let mut sum = 0.0f64;
        let mut sumsq = 0.0f64;
        let mut finite_count = 0u64;
        let mut above = 0u64;
        let mut period_total = 0.0f64;
        let mut period_count = 0u64;
        for w in 0..slots {
            let offset = if total > window_len {
                (((total - window_len) as u64 * w as u64) / denom) as usize
            } else {
                0
            };
            let win_start = start + offset;
            let win_end = (win_start + window_len).min(end);
            let mut pos = win_start;
            let mut previous_valid = false;
            let mut previous_time = 0.0f64;
            let mut previous_value = 0.0f64;
            let mut previous_crossing: Option<f64> = None;
            while pos < win_end {
                let ci = pos / chunk_rows;
                let local_start = pos - ci * chunk_rows;
                let chunk = *self
                    .chunks
                    .get(ci)
                    .ok_or_else(|| "数据块索引越界".to_owned())?;
                let stop = win_end.min((ci + 1) * chunk_rows);
                let count = stop - pos;
                let local_end = local_start + count;
                if local_end > chunk.rows as usize {
                    break;
                }
                let values = self.channel_values(ci, channel, local_start, local_end)?;
                let times = self.time_values(ci, local_start, local_end)?;
                for (offset_in, value) in values.iter().enumerate() {
                    let time = times
                        .get(offset_in)
                        .copied()
                        .unwrap_or(f64::NAN);
                    if !value.is_finite() || !time.is_finite() {
                        previous_valid = false;
                        previous_crossing = None;
                        continue;
                    }
                    let v = f64::from(*value);
                    sum += v;
                    sumsq += v * v;
                    finite_count += 1;
                    if v > threshold {
                        above += 1;
                    }
                    if previous_valid && previous_value <= threshold && v > threshold {
                        let delta = v - previous_value;
                        let frac = if delta.abs() > 1e-12 {
                            ((threshold - previous_value) / delta).clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        let crossing = previous_time + (time - previous_time) * frac;
                        if let Some(previous) = previous_crossing {
                            let dt = crossing - previous;
                            if dt > 0.0 {
                                period_total += dt;
                                period_count += 1;
                            }
                        }
                        previous_crossing = Some(crossing);
                    }
                    previous_valid = true;
                    previous_time = time;
                    previous_value = v;
                }
                pos = stop;
            }
        }
        if finite_count == 0 {
            return Ok([f64::NAN; 7]);
        }
        let mean = sum / finite_count as f64;
        let rms = (sumsq / finite_count as f64).sqrt();
        let period = if period_count > 0 {
            period_total / period_count as f64
        } else {
            f64::NAN
        };
        let frequency = if period.is_finite() && period > 0.0 {
            1_000_000.0 / period
        } else {
            f64::NAN
        };
        let duty = if spread > 1e-12 {
            above as f64 / finite_count as f64 * 100.0
        } else {
            f64::NAN
        };
        Ok([lo, hi, spread, mean, rms, frequency, duty])
    }

    fn stats_sync(
        &mut self,
        channels: &[f64],
        x0: f64,
        x1: f64,
    ) -> Result<Vec<f64>, String> {
        let n = self.header.rows as usize;
        let chunk_rows = self.header.chunk_rows as usize;
        if n == 0 || chunk_rows == 0 {
            return Ok(vec![f64::NAN; channels.len() * 7]);
        }
        let mut start = if x0.is_finite() {
            self.bound_index(x0, false).unwrap_or(0)
        } else {
            0
        };
        let mut end = if x1.is_finite() {
            self.bound_index(x1, true).unwrap_or(n)
        } else {
            n
        };
        start = start.min(n);
        end = end.min(n);
        if end <= start {
            start = 0;
            end = n;
        }
        let mut out = Vec::with_capacity(channels.len() * 7);
        for &channel_f in channels {
            if !channel_f.is_finite() || channel_f < 0.0 || channel_f as usize >= CHANNELS {
                out.extend_from_slice(&[f64::NAN; 7]);
                continue;
            }
            let channel = channel_f as usize;
            if end.saturating_sub(start) > STATS_SAMPLE_LIMIT {
                out.extend_from_slice(&self.stats_large_channel(channel, start, end)?);
                continue;
            }
            let first_chunk = start / chunk_rows;
            let last_chunk = (end - 1) / chunk_rows;
            let mut lo = f64::INFINITY;
            let mut hi = f64::NEG_INFINITY;
            let mut sum = 0.0f64;
            let mut sumsq = 0.0f64;
            let mut finite_count = 0u64;
            for ci in first_chunk..=last_chunk {
                let chunk = *self
                    .chunks
                    .get(ci)
                    .ok_or_else(|| "数据块索引越界".to_owned())?;
                let chunk_start = ci * chunk_rows;
                let local_start = start.max(chunk_start) - chunk_start;
                let local_end = end.min(chunk_start + chunk.rows as usize) - chunk_start;
                for value in self.channel_values(ci, channel, local_start, local_end)? {
                    if !value.is_finite() {
                        continue;
                    }
                    let v = f64::from(value);
                    if v < lo {
                        lo = v;
                    }
                    if v > hi {
                        hi = v;
                    }
                    sum += v;
                    sumsq += v * v;
                    finite_count += 1;
                }
            }
            if finite_count == 0 {
                out.extend_from_slice(&[f64::NAN; 7]);
                continue;
            }
            let mean = sum / finite_count as f64;
            let rms = (sumsq / finite_count as f64).sqrt();
            let threshold = (lo + hi) / 2.0;
            let spread = hi - lo;
            let mut above = 0u64;
            let mut previous_valid = false;
            let mut previous_time = 0.0f64;
            let mut previous_value = 0.0f64;
            let mut crossings: Vec<f64> = Vec::new();
            for ci in first_chunk..=last_chunk {
                let chunk = *self
                    .chunks
                    .get(ci)
                    .ok_or_else(|| "数据块索引越界".to_owned())?;
                let chunk_start = ci * chunk_rows;
                let local_start = start.max(chunk_start) - chunk_start;
                let local_end = end.min(chunk_start + chunk.rows as usize) - chunk_start;
                if local_end <= local_start {
                    continue;
                }
                let values = self.channel_values(ci, channel, local_start, local_end)?;
                self.ensure_time_chunk(ci)?;
                let Some(times) = self.time_cache.find(&ci) else {
                    continue;
                };
                for (offset, value) in values.iter().enumerate() {
                    let time = times
                        .get(local_start + offset)
                        .copied()
                        .unwrap_or(f64::NAN);
                    if !value.is_finite() || !time.is_finite() {
                        previous_valid = false;
                        continue;
                    }
                    let v = f64::from(*value);
                    if v > threshold {
                        above += 1;
                    }
                    if previous_valid && previous_value <= threshold && v > threshold {
                        let delta = v - previous_value;
                        let frac = if delta.abs() > 1e-12 {
                            ((threshold - previous_value) / delta).clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        crossings.push(previous_time + (time - previous_time) * frac);
                    }
                    previous_valid = true;
                    previous_time = time;
                    previous_value = v;
                }
            }
            let mut period = f64::NAN;
            if crossings.len() >= 2 {
                let mut total = 0.0f64;
                let mut count = 0u64;
                for pair in crossings.windows(2) {
                    let dt = pair[1] - pair[0];
                    if dt > 0.0 {
                        total += dt;
                        count += 1;
                    }
                }
                if count > 0 {
                    period = total / count as f64;
                }
            }
            let frequency = if period.is_finite() && period > 0.0 {
                1_000_000.0 / period
            } else {
                f64::NAN
            };
            let duty = if spread > 1e-12 {
                above as f64 / finite_count as f64 * 100.0
            } else {
                f64::NAN
            };
            out.extend_from_slice(&[lo, hi, spread, mean, rms, frequency, duty]);
        }
        Ok(out)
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
            time_cache: LruCache::new(TIME_CHUNK_CACHE),
            value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
            tile_cache: LruCache::new(BUCKET_TILE_CACHE),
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
            wave.time_cache = LruCache::new(TIME_CHUNK_CACHE);
            wave.value_cache = ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES);
            wave.tile_cache = LruCache::new(BUCKET_TILE_CACHE);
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
        self.nearest_index(x).map(|v| v as f64).unwrap_or(-1.0)
    }

    fn nearest_index(&mut self, x: f64) -> Option<usize> {
        let n = self.header.rows as usize;
        if !self.ready() || n == 0 || x.is_nan() {
            return None;
        }
        let i = self.bound_index(x, false).unwrap_or(0);
        if i <= 0 {
            return Some(0);
        }
        if i >= n {
            return Some(n - 1);
        }
        let left = self.time_at(i - 1).unwrap_or(f64::NAN);
        let right = self.time_at(i).unwrap_or(f64::NAN);
        if !left.is_finite() || !right.is_finite() {
            return Some(i - 1);
        }
        if x - left <= right - x {
            Some(i - 1)
        } else {
            Some(i)
        }
    }

    /// Values of every channel at the sample nearest `time` (microseconds).
    pub fn values_at(&mut self, time: f64) -> Vec<f64> {
        let n = self.header.rows as usize;
        let Some(index) = self.nearest_index(time) else {
            return vec![f64::NAN; CHANNELS];
        };
        if index >= n {
            return vec![f64::NAN; CHANNELS];
        }
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 {
            return vec![f64::NAN; CHANNELS];
        }
        let ci = index / chunk_rows;
        let local = index - ci * chunk_rows;
        if self.value_cache.find(&ci).is_some() {
            let Some(chunk) = self.chunks.get(ci) else {
                return vec![f64::NAN; CHANNELS];
            };
            let rows = chunk.rows as usize;
            let values = self.value_cache.find(&ci).unwrap();
            return (0..CHANNELS)
                .map(|channel| {
                    let value = values
                        .get(channel * rows + local)
                        .copied()
                        .unwrap_or(f32::NAN);
                    if value.is_finite() {
                        f64::from(value)
                    } else {
                        f64::NAN
                    }
                })
                .collect();
        }
        (0..CHANNELS)
            .map(|channel| self.value_at(channel, index).unwrap_or(f64::NAN))
            .collect()
    }

    /// Automatic statistics per channel over `[x0, x1]`: min, max, Vpp, mean, RMS, frequency (Hz), duty (%).
    pub async fn stats(
        this: Instance<Self>,
        channels: Vec<f64>,
        x0: f64,
        x1: f64,
    ) -> Result<Vec<f64>, String> {
        let path = this.with(|wave| {
            if wave.ready() {
                Some(wave.path.clone())
            } else {
                None
            }
        });
        let Some(path) = path else {
            return Ok(Vec::new());
        };
        blocking(move || -> Result<Vec<f64>, String> {
            let opened = open_wave(&path)?;
            let mut wave = WaveFile {
                path,
                file: Some(opened.file),
                header: opened.header,
                chunks: opened.chunks,
                time_cache: LruCache::new(TIME_CHUNK_CACHE),
                value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
                tile_cache: LruCache::new(BUCKET_TILE_CACHE),
            };
            wave.stats_sync(&channels, x0, x1)
        })
        .await
        .map_err(|error| error.to_string())?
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
        let samples = i1 - i0;
        if samples <= cols.saturating_mul(2) {
            self.raw_trace(s, x0, x1, y0, y1, left, top, width, height, i0, i1)
        } else {
            let window = self.pyramid_window(i0, i1, cols);
            let too_coarse = window
                .map(|(_, _, _, count)| count > 0 && (count as f64) * 1.25 < width)
                .unwrap_or(true);
            if too_coarse && samples <= RAW_COLUMN_LIMIT && samples as f64 <= 16.0 * width {
                self.column_trace(s, x0, x1, y0, y1, left, top, width, height, i0, i1, cols)
            } else if too_coarse {
                let level = window
                    .map(|(level, _, _, _)| level.saturating_sub(1))
                    .unwrap_or(0);
                self.bucket_column_trace(
                    s, level, x0, x1, y0, y1, left, top, width, height, i0, i1, cols,
                )
            } else if let Some((level, _, _, count)) = window {
                if (count as f64) > (cols as f64) * 1.25 {
                    self.bucket_column_trace(
                        s, level, x0, x1, y0, y1, left, top, width, height, i0, i1, cols,
                    )
                } else {
                    self.pyramid_trace(s, x0, x1, y0, y1, left, top, width, height, i0, i1, cols)
                }
            } else {
                self.pyramid_trace(s, x0, x1, y0, y1, left, top, width, height, i0, i1, cols)
            }
        }
    }

    /// Warms the caches for a view window off the UI thread.
    /// `opts = [x0, x1, width, density, center]`
    pub async fn prefetch(this: Instance<Self>, opts: Vec<f64>) -> Result<(), String> {
        if opts.len() < 5 || !opts.iter().all(|v| v.is_finite()) {
            return Ok(());
        }
        let (x0, x1, width, density, center) = (opts[0], opts[1], opts[2], opts[3], opts[4]);
        if !(x1 > x0) || !(width > 0.0) {
            return Ok(());
        }
        let Some(path) = this.with(|wave| {
            if wave.ready() && wave.header.rows > 0 {
                Some(wave.path.clone())
            } else {
                None
            }
        }) else {
            return Ok(());
        };
        let data = blocking(move || -> Result<PrefetchData, String> {
            let opened = open_wave(&path)?;
            let mut wave = WaveFile {
                path,
                file: Some(opened.file),
                header: opened.header,
                chunks: opened.chunks,
                time_cache: LruCache::new(TIME_CHUNK_CACHE),
                value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
                tile_cache: LruCache::new(BUCKET_TILE_CACHE),
            };
            wave.prefetch_sync(x0, x1, width, density, center)?;
            Ok(PrefetchData {
                times: wave.time_cache.entries,
                values: wave.value_cache.entries,
                tiles: wave.tile_cache.entries,
            })
        })
        .await
        .map_err(|error| error.to_string())??;
        this.with_mut(|wave| {
            if !wave.ready() {
                return;
            }
            for (ci, values) in data.times {
                if wave.time_cache.find(&ci).is_none() {
                    wave.time_cache.put(ci, values);
                }
            }
            for (ci, values) in data.values {
                if wave.value_cache.find(&ci).is_none() {
                    wave.value_cache.put(ci, values);
                }
            }
            for (key, buf) in data.tiles {
                if wave.tile_cache.find(&key).is_none() {
                    wave.tile_cache.put(key, buf);
                }
            }
        });
        Ok(())
    }

    fn prefetch_sync(
        &mut self,
        x0: f64,
        x1: f64,
        width: f64,
        density: f64,
        center: f64,
    ) -> Result<(), String> {
        if !self.ready() || self.header.rows == 0 || !(x1 > x0) || !(width > 0.0) {
            return Ok(());
        }
        let density = if density.is_finite() && density > 0.0 {
            density
        } else {
            1.0
        };
        let cols = ((width * density).ceil() as usize).max(1);
        let n = self.header.rows as usize;
        let i0 = self.bound_index(x0, false).unwrap_or(0).saturating_sub(1);
        let i1 = (self
            .bound_index(x1, true)
            .unwrap_or(n)
            .saturating_add(1))
        .min(n);
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 || self.chunks.is_empty() {
            return Ok(());
        }
        let chunks = self.chunks.len();
        let mut load_chunk = vec![center, x0, x1, (x0 + x1) / 2.0];
        let samples = i1.saturating_sub(i0);
        let raw = samples > 0 && samples <= cols.saturating_mul(2);
        let column_scan = samples > 0
            && !raw
            && samples <= RAW_COLUMN_LIMIT
            && samples as f64 <= 16.0 * width;
        if i1 > i0 {
            let first = i0 / chunk_rows;
            let last = (i1 - 1) / chunk_rows;
            for ci in first..=last.min(first + 1) {
                load_chunk.push(self.chunk_time(ci.min(chunks - 1)));
            }
            if raw || column_scan {
                let end = if raw { last.min(first + 2) } else { last };
                for ci in first..=end {
                    self.ensure_time_chunk(ci)?;
                    self.ensure_value_chunk(ci)?;
                }
            }
        }
        for time in load_chunk {
            if !time.is_finite() {
                continue;
            }
            if let Ok(Some(index)) = self.nearest_index_result(time) {
                let ci = (index / chunk_rows).min(chunks - 1);
                self.ensure_time_chunk(ci)?;
            }
        }
        if let Ok(Some(index)) = self.nearest_index_result(center) {
            let ci = (index / chunk_rows).min(chunks - 1);
            self.ensure_time_chunk(ci)?;
            self.ensure_value_chunk(ci)?;
        }
        if i1 > i0 {
            let coarse_cols = ((cols + 3) / 4).max(1);
            let targets: Vec<usize> = if raw {
                vec![coarse_cols]
            } else {
                vec![cols, coarse_cols]
            };
            let mut loaded: Vec<(usize, usize, usize)> = Vec::new();
            for target_cols in targets {
                let Some((level, b0, b1, _count)) = self.pyramid_window(i0, i1, target_cols) else {
                    continue;
                };
                if loaded
                    .iter()
                    .any(|&(l, a, b)| l == level && a == b0 && b == b1)
                {
                    continue;
                }
                loaded.push((level, b0, b1));
                let total = self.header.level_counts.get(level).copied().unwrap_or(0) as usize;
                if total == 0 || b1 <= b0 {
                    continue;
                }
                let first_tile = b0 / BUCKET_TILE;
                let last_bucket = b1.min(total) - 1;
                let last_tile = last_bucket / BUCKET_TILE;
                let from = first_tile.saturating_sub(1);
                let to = last_tile + 1;
                for tile in from..=to {
                    if tile * BUCKET_TILE < total {
                        self.ensure_tile(level, tile)?;
                    }
                }
            }
        }
        Ok(())
    }

    fn chunk_time(&self, index: usize) -> f64 {
        self.chunks
            .get(index)
            .map(|chunk| chunk.first_time)
            .unwrap_or(f64::NAN)
    }

    fn nearest_index_result(&mut self, time: f64) -> Result<Option<usize>, String> {
        if !time.is_finite() {
            return Ok(None);
        }
        Ok(self.nearest_index(time))
    }
}

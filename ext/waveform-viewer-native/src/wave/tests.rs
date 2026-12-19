use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::format::open_wave;
use super::ingest::{convert_csv_file, parse_number};
use super::*;

static TEST_TMP: AtomicU64 = AtomicU64::new(1);
    fn temp_file(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "nsh-wave-test-{}-{}-{}",
            name,
            std::process::id(),
            TEST_TMP.fetch_add(1, Ordering::Relaxed)
        ))
    }

    fn write_csv(path: &Path, rows: usize, malformed: bool) {
        let mut s = String::new();
        for i in 0..rows {
            let t = 1.3762445039174 + i as f64 * 1.25e-10;
            s.push_str(&format!("{:.13E}, ", t));
            for c in 0..CHANNELS {
                let v = ((i as f64 * 0.013 + c as f64 * 0.11).sin()) * (0.5 + c as f64 * 0.05);
                s.push_str(&format!("{:.6E}", v));
                if c + 1 < CHANNELS {
                    s.push_str(", ");
                }
            }
            s.push('\n');
        }
        if malformed {
            s.push_str("nope, bad, 1,2,3,4,5,6\n");
        }
        fs::write(path, s).unwrap();
    }

    #[test]
    fn csv_roundtrip_and_exact_queries() {
        let csv = temp_file("roundtrip.csv");
        let wfm = temp_file("roundtrip.wfm");
        write_csv(&csv, 20_003, true);
        let meta = convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref())
            .unwrap();
        assert_eq!(meta[0] as usize, 20_004);
        assert!((meta[2] - 20_003.0 * 1.25e-4).abs() < 1e-3);
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, 20_004);
        assert_eq!(opened.header.pyramid_levels > 0, true);
        let mut wave = WaveFile {
            path: wfm.to_string_lossy().into_owned(),
            file: Some(opened.file),
            header: opened.header,
            chunks: opened.chunks,
            time_cache: LruCache::new(TIME_CHUNK_CACHE),
            value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
            tile_cache: LruCache::new(BUCKET_TILE_CACHE),
        };
        // Raw values and bounds.
        let y = wave.y(0.0, 17.0);
        assert!(y.is_finite());
        assert_eq!(wave.lower_bound(-1.0), 0.0);
        assert_eq!(wave.upper_bound(wave.header.span + 1.0), 20_004.0);
        let sample = wave.sample(0.0, 0.0025);
        assert!(sample.is_finite() || sample.is_nan());
        // Exact range matches a raw scan over the same f32 values.
        let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
        for i in 300usize..19_000 {
            let v = wave.value_at(1, i).unwrap();
            if v.is_finite() {
                lo = lo.min(v);
                hi = hi.max(v);
            }
        }
        let ext = wave.extent(1.0, 300.0, 19_000.0);
        assert!((ext[0] - lo).abs() < 1e-5 && (ext[1] - hi).abs() < 1e-5);
        // Pyramid trace stays bounded in points and raw zoom trace is nonempty.
        let full = wave
            .trace(0.0, vec![0.0, wave.header.span, -1.0, 1.0, 0.0, 0.0, 1000.0, 200.0, 1.0])
            .unwrap();
        assert!(full.starts_with('M'));
        assert!(full.len() > 1000, "full trace should span the waveform");
        // Zoom into a tiny window (< 2 columns) uses exact raw samples.
        let raw = wave
            .trace(0.0, vec![0.0, 0.0005, -1.0, 1.0, 0.0, 0.0, 1000.0, 200.0, 1.0])
            .unwrap();
        assert!(raw.starts_with('M'));
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn parse_number_handles_act_csv_forms() {
        assert_eq!(parse_number(b" 1.3762445039174E+00\r"), 1.3762445039174);
        assert!((parse_number(b"5.7SS5054E-01")).is_nan());
        assert!(parse_number(b"").is_nan());
    }

    #[test]
    fn multi_chunk_bounds_and_pyramid_ranges() {
        let csv = temp_file("multichunk.csv");
        let wfm = temp_file("multichunk.wfm");
        let rows = 70_003usize;
        let mut s = String::with_capacity(rows * 96);
        for i in 0..rows {
            let t = i as f64 * 1e-6;
            s.push_str(&format!("{t:.9E}"));
            for c in 0..CHANNELS {
                let v = ((i as f64 * 0.001 + c as f64).sin()) * 2.0;
                s.push_str(&format!(", {v:.6E}"));
            }
            s.push('\n');
        }
        fs::write(&csv, s).unwrap();
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, rows as u64);
        assert_eq!(opened.chunks.len(), 2);
        assert!(opened.header.pyramid_levels >= 4);
        let mut wave = WaveFile {
            path: wfm.to_string_lossy().into_owned(),
            file: Some(opened.file),
            header: opened.header,
            chunks: opened.chunks,
            time_cache: LruCache::new(TIME_CHUNK_CACHE),
            value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
            tile_cache: LruCache::new(BUCKET_TILE_CACHE),
        };
        let t_before = wave.time_at(65_535).unwrap();
        let t_boundary = wave.time_at(65_536).unwrap();
        assert_eq!(wave.lower_bound(t_before), 65_535.0);
        assert_eq!(wave.lower_bound(t_boundary), 65_536.0);
        assert_eq!(wave.upper_bound(t_boundary), 65_537.0);
        assert_eq!(wave.upper_bound(1e9), rows as f64);
        let mid = wave.sample(2.0, t_boundary);
        assert!((mid - wave.y(2.0, 65_536.0)).abs() < 1e-3);
        let range = wave.extent(2.0, 65_530.0, 65_545.0);
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for i in 65_530usize..65_545 {
            let v = wave.value_at(2, i).unwrap();
            lo = lo.min(v);
            hi = hi.max(v);
        }
        assert!((range[0] - lo).abs() < 1e-6);
        assert!((range[1] - hi).abs() < 1e-6);
        let path = wave
            .trace(2.0, vec![0.0, rows as f64 - 1.0, -2.5, 2.5, 0.0, 0.0, 300.0, 100.0, 1.0])
            .unwrap();
        assert!(path.starts_with('M'));
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }



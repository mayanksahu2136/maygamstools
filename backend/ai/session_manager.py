"""Thread-safe LRU ONNX Runtime session manager with reference-counted eviction.

Prevents loading multiple heavy models (e.g., ISNet + Real-ESRGAN + GFPGAN)
simultaneously inside memory-constrained CPU containers while staying safe for
concurrent threads.
"""
from __future__ import annotations

import ctypes
import gc
import os
import threading
import time
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Dict, Iterator, Optional

import onnxruntime as ort


def _default_intra_threads() -> int:
    env_val = os.environ.get("ORT_INTRA_THREADS")
    if env_val:
        try:
            return max(1, int(env_val))
        except ValueError:
            pass
    return min(4, max(1, os.cpu_count() or 2))


def _trim_process_heap() -> None:
    """Returns freed glibc heap pages back to the OS on Linux containers."""
    try:
        libc = ctypes.CDLL("libc.so.6")
        if hasattr(libc, "malloc_trim"):
            libc.malloc_trim(0)
    except Exception:
        pass


@dataclass
class _SessionEntry:
    key: str
    model_path: str
    session: ort.InferenceSession
    refcount: int = 0
    last_used: float = field(default_factory=time.monotonic)


class OnnxSessionManager:
    """Manages ONNX Runtime CPU sessions with strict eviction and GC."""

    def __init__(self, max_cached: Optional[int] = None) -> None:
        if max_cached is None:
            try:
                max_cached = max(1, int(os.environ.get("ORT_MAX_CACHED_SESSIONS", "1")))
            except ValueError:
                max_cached = 1
        self.max_cached = max(1, max_cached)
        self._lock = threading.RLock()
        self._entries: "OrderedDict[str, _SessionEntry]" = OrderedDict()
        self.loads = 0
        self.evictions = 0

    def _build_session(self, model_path: str) -> ort.InferenceSession:
        if not model_path or not os.path.isfile(model_path):
            raise FileNotFoundError(f"ONNX model file not found: {model_path}")
        if os.path.getsize(model_path) < 1024:
            raise RuntimeError(f"ONNX model file appears corrupted or truncated: {model_path}")

        opts = ort.SessionOptions()
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        # Disable persistent CPU arena & memory pattern so evicted sessions release RAM cleanly
        opts.enable_cpu_mem_arena = False
        opts.enable_mem_pattern = False
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        opts.intra_op_num_threads = _default_intra_threads()
        opts.inter_op_num_threads = 1

        return ort.InferenceSession(
            model_path,
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )

    def _evict_idle_locked(self, target_size: int) -> int:
        evicted = 0
        # Walk LRU order and evict only entries with refcount == 0
        for key in list(self._entries.keys()):
            if len(self._entries) <= target_size:
                break
            entry = self._entries[key]
            if entry.refcount == 0:
                del self._entries[key]
                del entry.session
                evicted += 1
                self.evictions += 1
        if evicted > 0:
            gc.collect()
            _trim_process_heap()
        return evicted

    @contextmanager
    def acquire(self, key: str, model_path: str) -> Iterator[ort.InferenceSession]:
        """Thread-safely borrows an ONNX session and evicts idle sessions on model switch."""
        entry: Optional[_SessionEntry] = None
        with self._lock:
            existing = self._entries.get(key)
            if existing is not None and existing.model_path == model_path:
                self._entries.move_to_end(key)
                existing.refcount += 1
                existing.last_used = time.monotonic()
                entry = existing
            else:
                # If path changed for same key and idle, remove old version first
                if existing is not None and existing.refcount == 0:
                    del self._entries[key]
                    del existing.session
                    self.evictions += 1
                    gc.collect()
                    _trim_process_heap()

                # Evict idle LRU models before loading the new session
                self._evict_idle_locked(target_size=self.max_cached - 1)
                session = self._build_session(model_path)
                entry = _SessionEntry(
                    key=key,
                    model_path=model_path,
                    session=session,
                    refcount=1,
                    last_used=time.monotonic(),
                )
                self._entries[key] = entry
                self.loads += 1

        try:
            yield entry.session
        finally:
            with self._lock:
                entry.refcount = max(0, entry.refcount - 1)
                entry.last_used = time.monotonic()
                # If concurrent requests temporarily pushed us above max_cached, trim idle now
                if len(self._entries) > self.max_cached:
                    self._evict_idle_locked(target_size=self.max_cached)

    def evict_all(self) -> int:
        with self._lock:
            return self._evict_idle_locked(target_size=0)

    def stats(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "cached_keys": list(self._entries.keys()),
                "active_refcounts": {k: v.refcount for k, v in self._entries.items()},
                "max_cached": self.max_cached,
                "loads": self.loads,
                "evictions": self.evictions,
            }


SESSION_MANAGER = OnnxSessionManager()

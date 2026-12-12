// Benchmarks route
// GET /api/benchmarks — sourced final cutoffs, filtered by interests in the client

import { Router } from "express";
import { logError } from "../lib/logError.js";
import { readBenchmarks } from "../services/benchmarks.js";

const router = Router();

router.get("/", async (_req, res) => {
  try {
    const benchmarks = await readBenchmarks();
    res.json(benchmarks);
  } catch (err) {
    logError("benchmarks", err);
    res.status(500).json({ error: "Chưa tải được điểm chuẩn. Bạn thử lại nhé." });
  }
});

export default router;

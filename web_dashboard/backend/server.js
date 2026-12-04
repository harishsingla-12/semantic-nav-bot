require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");

const app = express();
app.use(cors());
app.use(express.json());

// Mission Telemetry Schema
const missionLogSchema = new mongoose.Schema({
  eventType: {
    type: String,
    enum: ["GOAL_SENT", "PERSON_YIELD", "ARRIVED", "MANUAL_STOP", "SYSTEM"],
    default: "SYSTEM",
  },
  message: { type: String, required: true },
  robotPose: {
    x: Number,
    y: Number,
  },
  targetPose: {
    x: Number,
    y: Number,
  },
  detections: [
    {
      name: String,
      score: Number,
    },
  ],
  createdAt: { type: Date, default: Date.now },
});

const MissionLog = mongoose.model("MissionLog", missionLogSchema);

// Fetch latest 30 mission logs
app.get("/api/logs", async (req, res) => {
  try {
    const logs = await MissionLog.find().sort({ createdAt: -1 }).limit(30);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Save a new telemetry event
app.post("/api/logs", async (req, res) => {
  try {
    const entry = await MissionLog.create(req.body);
    res.status(201).json(entry);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Clear logs (useful before starting a live demo)
app.delete("/api/logs", async (req, res) => {
  try {
    await MissionLog.deleteMany({});
    res.json({ cleared: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 5000;
mongoose
  .connect(process.env.MONGO_URI)
  .then(() => {
    console.log("MongoDB Atlas connected");
    app.listen(PORT, () => console.log(`Telemetry API running on http://localhost:${PORT}`));
  })
  .catch((err) => {
    console.error("MongoDB connection failed:", err.message);
    process.exit(1);
  });

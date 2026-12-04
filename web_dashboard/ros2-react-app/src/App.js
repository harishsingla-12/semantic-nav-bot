import React, { useEffect, useRef, useState } from "react";
import ROSLIB from "roslib";

const ROSBRIDGE_URL = "ws://localhost:9090";
const YIELD_DURATION_SEC = 3;
const YIELD_COOLDOWN_MS = 10000;
const TELEMETRY_API = "http://localhost:5000/api/logs";

export default function App() {
  const canvasRef = useRef(null);
  const rosRef = useRef(null);
  const cmdVelRef = useRef(null);
  const goalPubRef = useRef(null);
  const cancelNavClientRef = useRef(null);

  const mapRef = useRef(null);
  const robotPoseRef = useRef(null);
  const pathRef = useRef([]);
  const goalMarkerRef = useRef(null);
  const mapCanvasRef = useRef(null);
  const lastOdomRef = useRef(null);
  const mapToOdomRef = useRef({ tx: 0, ty: 0, dyaw: 0 });

  const isAutonomousRef = useRef(false);
  const manualForwardRef = useRef(false);
  const manualTimersRef = useRef([]);
  const clearManualTimers = () => {
    manualTimersRef.current.forEach((t) => clearTimeout(t));
    manualTimersRef.current = [];
  };
  const yieldRef = useRef({
    active: false,
    cooldownUntil: 0,
    resumeTimeout: null,
    stopInterval: null,
    countdownInterval: null,
  });


  const [connected, setConnected] = useState(false);
  const [mapStats, setMapStats] = useState(null);
  const [robotCoords, setRobotCoords] = useState({ x: 0, y: 0, yaw: 0, ready: false });
  const [goalCoords, setGoalCoords] = useState(null);
  const [detections, setDetections] = useState([]);
  const [autoStopPerson, setAutoStopPerson] = useState(true);
  const [modeLabel, setModeLabel] = useState("IDLE / MANUAL");
  const [yieldCountdown, setYieldCountdown] = useState(0);
  const [statusMsg, setStatusMsg] = useState("Waiting for /global_costmap/costmap...");
  const [eventLog, setEventLog] = useState([]);
  const [dbLogs, setDbLogs] = useState([]);
  const [dbConnected, setDbConnected] = useState(false);
  const [reconnectCount, setReconnectCount] = useState(0);

  const autoStopRef = useRef(autoStopPerson);
  useEffect(() => {
    autoStopRef.current = autoStopPerson;
  }, [autoStopPerson]);

  const fetchDbLogs = async () => {
    try {
      const res = await fetch(TELEMETRY_API);
      if (!res.ok) return;
      const data = await res.json();
      setDbLogs(data);
      setDbConnected(true);
    } catch (e) {
      setDbConnected(false);
    }
  };

  useEffect(() => {
    fetchDbLogs();
  }, []);

  const saveTelemetry = async (eventType, message, extra = {}) => {
    try {
      const res = await fetch(TELEMETRY_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType,
          message,
          robotPose: robotPoseRef.current
            ? {
                x: Number(robotPoseRef.current.x.toFixed(2)),
                y: Number(robotPoseRef.current.y.toFixed(2)),
              }
            : undefined,
          ...extra,
        }),
      });
      if (res.ok) {
        const saved = await res.json();
        setDbLogs((prev) => [saved, ...prev.slice(0, 29)]);
        setDbConnected(true);
      }
    } catch (e) {
      setDbConnected(false);
    }
  };

  const clearDbLogs = async () => {
    try {
      const res = await fetch(TELEMETRY_API, { method: "DELETE" });
      if (res.ok) setDbLogs([]);
    } catch (e) {
      setDbConnected(false);
    }
  };

  const addLog = (text) => {
    const time = new Date().toLocaleTimeString();
    setEventLog((prev) => [`[${time}] ${text}`, ...prev.slice(0, 19)]);
  };

  const getYaw = (q) => {
    if (!q) return 0;
    return Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
  };

  const sendVelocity = (linear, angular) => {
    if (!cmdVelRef.current) return;
    cmdVelRef.current.publish(
      new ROSLIB.Message({
        linear: { x: linear, y: 0.0, z: 0.0 },
        angular: { x: 0.0, y: 0.0, z: angular },
      })
    );
  };

  const cancelNav2Goal = () => {
    if (cancelNavClientRef.current) {
      const request = new ROSLIB.ServiceRequest({
        goal_info: {
          goal_id: { uuid: new Array(16).fill(0) },
          stamp: { sec: 0, nanosec: 0 },
        },
      });
      cancelNavClientRef.current.callService(request, () => {}, () => {});
    }
    sendVelocity(0, 0);
  };

  const publishGoal = (worldX, worldY) => {
    if (!goalPubRef.current) return;
    const goalMsg = new ROSLIB.Message({
      header: {
        frame_id: "map",
        stamp: { sec: 0, nanosec: 0 },
      },
      pose: {
        position: { x: worldX, y: worldY, z: 0.0 },
        orientation: { x: 0.0, y: 0.0, z: 0.0, w: 1.0 },
      },
    });
    goalPubRef.current.publish(goalMsg);
  };

  const clearYieldTimers = () => {
    const y = yieldRef.current;
    if (y.resumeTimeout) clearTimeout(y.resumeTimeout);
    if (y.stopInterval) clearInterval(y.stopInterval);
    if (y.countdownInterval) clearInterval(y.countdownInterval);
    y.resumeTimeout = null;
    y.stopInterval = null;
    y.countdownInterval = null;
    y.active = false;
    setYieldCountdown(0);
  };

  const triggerSafetyYield = (detectedList = []) => {
    const y = yieldRef.current;
    y.active = true;
    setModeLabel("SAFETY YIELD (3s)");
    setYieldCountdown(YIELD_DURATION_SEC);
    addLog(`⚠️ PERSON detected — Yielding for ${YIELD_DURATION_SEC}s before re-routing...`);
    saveTelemetry("PERSON_YIELD", "Person detected by YOLO11 — 3s safety yield triggered", {
      detections: detectedList,
    });

    cancelNav2Goal();
    y.stopInterval = setInterval(() => sendVelocity(0, 0), 100);

    let remaining = YIELD_DURATION_SEC;
    y.countdownInterval = setInterval(() => {
      remaining -= 1;
      setYieldCountdown(Math.max(0, remaining));
    }, 1000);

    y.resumeTimeout = setTimeout(() => {
      clearYieldTimers();
      yieldRef.current.cooldownUntil = Date.now() + YIELD_COOLDOWN_MS;

      if (isAutonomousRef.current && goalMarkerRef.current) {
        const { x, y: gy } = goalMarkerRef.current;
        setModeLabel("AUTONOMOUS (RE-ROUTING)");
        publishGoal(x, gy);
        addLog(`✅ Yield complete — Re-navigating around person to (${x.toFixed(2)}m, ${gy.toFixed(2)}m)`);
      }
    }, YIELD_DURATION_SEC * 1000);
  };

  const buildMapCanvas = (map) => {
    if (!mapCanvasRef.current) {
      mapCanvasRef.current = document.createElement("canvas");
    }
    const { width, height } = map.info;
    const offscreen = mapCanvasRef.current;
    if (offscreen.width !== width || offscreen.height !== height) {
      offscreen.width = width;
      offscreen.height = height;
    }
    const ctx = offscreen.getContext("2d");
    const imgData = ctx.createImageData(width, height);
    const data = map.data;

    for (let my = 0; my < height; my++) {
      const cy = height - 1 - my;
      for (let mx = 0; mx < width; mx++) {
        const val = data[my * width + mx];
        let r, g, b;
        if (val === -1) {
          r = 100; g = 116; b = 139;
        } else if (val === 0) {
          r = 255; g = 255; b = 255;
        } else if (val >= 99) {
          r = 0; g = 0; b = 0;
        } else if (val >= 50) {
          r = 239; g = 68; b = 68;
        } else {
          r = 253; g = 186; b = 116;
        }
        const idx = (cy * width + mx) * 4;
        imgData.data[idx] = r;
        imgData.data[idx + 1] = g;
        imgData.data[idx + 2] = b;
        imgData.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  };

  const renderCanvas = () => {
    const canvas = canvasRef.current;
    const map = mapRef.current;
    if (!canvas || !map || !mapCanvasRef.current) return;

    const { width, height, resolution, origin } = map.info;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const ctx = canvas.getContext("2d");
    ctx.drawImage(mapCanvasRef.current, 0, 0);

    const worldToCanvas = (wx, wy) => ({
      cx: (wx - origin.position.x) / resolution,
      cy: height - (wy - origin.position.y) / resolution,
    });

    if (pathRef.current.length > 1) {
      ctx.beginPath();
      ctx.strokeStyle = "#22c55e";
      ctx.lineWidth = Math.max(1.5, width / 180);
      pathRef.current.forEach((p, idx) => {
        const { cx, cy } = worldToCanvas(p.pose.position.x, p.pose.position.y);
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();
    }

    if (goalMarkerRef.current) {
      const { cx, cy } = worldToCanvas(goalMarkerRef.current.x, goalMarkerRef.current.y);
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(3, width / 80), 0, Math.PI * 2);
      ctx.fillStyle = "#ef4444";
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    if (robotPoseRef.current) {
      const { x, y, yaw } = robotPoseRef.current;
      const { cx, cy } = worldToCanvas(x, y);
      const rSize = Math.max(4, width / 65);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-yaw);

      ctx.beginPath();
      ctx.arc(0, 0, rSize, 0, Math.PI * 2);
      ctx.fillStyle = "#3b82f6";
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(rSize * 1.8, 0);
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.restore();
    }
  };

  useEffect(() => {
    let isCancelled = false;
    let retryTimer = null;

    const ros = new ROSLIB.Ros({ url: ROSBRIDGE_URL });
    rosRef.current = ros;

    ros.on("connection", () => {
      if (isCancelled) return;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      setConnected(true);
      addLog("Connected to ROS 2 WebSocket (port 9090)");
    });

    ros.on("close", () => {
      if (isCancelled) return;
      setConnected(false);
      addLog("Disconnected from rosbridge — reconnecting in 2s...");
      if (!retryTimer) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          setReconnectCount((c) => c + 1);
        }, 2000);
      }
    });

    ros.on("error", () => {
      if (!isCancelled) setConnected(false);
    });

    cmdVelRef.current = new ROSLIB.Topic({
      ros,
      name: "/cmd_vel",
      messageType: "geometry_msgs/msg/Twist",
    });

    goalPubRef.current = new ROSLIB.Topic({
      ros,
      name: "/goal_pose",
      messageType: "geometry_msgs/msg/PoseStamped",
    });

    cancelNavClientRef.current = new ROSLIB.Service({
      ros,
      name: "/navigate_to_pose/_action/cancel_goal",
      serviceType: "action_msgs/srv/CancelGoal",
    });

    
    const mapSub = new ROSLIB.Topic({
      ros,
      name: "/global_costmap/costmap",
      messageType: "nav_msgs/msg/OccupancyGrid",
      throttle_rate: 4000,
    });
    mapSub.subscribe((msg) => {
      mapRef.current = msg;
      buildMapCanvas(msg);
      setMapStats({
        width: msg.info.width,
        height: msg.info.height,
        res: msg.info.resolution.toFixed(2),
      });
      setStatusMsg("Live SLAM Costmap Active — Click anywhere to navigate");
      renderCanvas();
    });

    
    const poseSub = new ROSLIB.Topic({
      ros,
      name: "/pose",
      messageType: "geometry_msgs/msg/PoseWithCovarianceStamped",
      throttle_rate: 250,
    });
    poseSub.subscribe((msg) => {
      const p = msg.pose.pose.position;
      const yaw = getYaw(msg.pose.pose.orientation);
      if (lastOdomRef.current) {
        const dyaw = yaw - lastOdomRef.current.yaw;
        const cos = Math.cos(dyaw);
        const sin = Math.sin(dyaw);
        mapToOdomRef.current = {
          tx: p.x - (lastOdomRef.current.x * cos - lastOdomRef.current.y * sin),
          ty: p.y - (lastOdomRef.current.x * sin + lastOdomRef.current.y * cos),
          dyaw,
        };
      }
      robotPoseRef.current = { x: p.x, y: p.y, yaw };
      setRobotCoords({ x: p.x, y: p.y, yaw, ready: true });
      renderCanvas();
    });

    
    const odomSub = new ROSLIB.Topic({
      ros,
      name: "/odom",
      messageType: "nav_msgs/msg/Odometry",
      throttle_rate: 100,
    });
    odomSub.subscribe((msg) => {
      const p = msg.pose.pose.position;
      const yaw = getYaw(msg.pose.pose.orientation);
      lastOdomRef.current = { x: p.x, y: p.y, yaw };

      const { tx, ty, dyaw } = mapToOdomRef.current;
      const cos = Math.cos(dyaw);
      const sin = Math.sin(dyaw);
      const mx = tx + p.x * cos - p.y * sin;
      const my = ty + p.x * sin + p.y * cos;
      const myaw = yaw + dyaw;

      robotPoseRef.current = { x: mx, y: my, yaw: myaw };
      setRobotCoords({ x: mx, y: my, yaw: myaw, ready: true });

      if (isAutonomousRef.current && !yieldRef.current.active && goalMarkerRef.current) {
        const dist = Math.hypot(mx - goalMarkerRef.current.x, my - goalMarkerRef.current.y);
        if (dist < 0.35) {
          isAutonomousRef.current = false;
          setModeLabel("TARGET REACHED");
          addLog("🎯 Arrived at target destination");
          saveTelemetry("ARRIVED", "Robot arrived at autonomous target", {
            targetPose: {
              x: Number(goalMarkerRef.current.x.toFixed(2)),
              y: Number(goalMarkerRef.current.y.toFixed(2)),
            },
          });
        }
      }
      renderCanvas();
    });

    const planSub = new ROSLIB.Topic({
      ros,
      name: "/plan",
      messageType: "nav_msgs/msg/Path",
      throttle_rate: 250,
    });
    planSub.subscribe((msg) => {
      pathRef.current = msg.poses || [];
      renderCanvas();
    });

    const yoloSub = new ROSLIB.Topic({
      ros,
      name: "/yolo/detections_json",
      messageType: "std_msgs/msg/String",
      throttle_rate: 300,
    });
    yoloSub.subscribe((msg) => {
      try {
        const list = JSON.parse(msg.data || "[]");
        setDetections(list);

        const seesPerson = list.some((d) => d.name.toLowerCase() === "person");
        const now = Date.now();

        if (autoStopRef.current && seesPerson) {
          if (
            isAutonomousRef.current &&
            !yieldRef.current.active &&
            now >= yieldRef.current.cooldownUntil &&
            goalMarkerRef.current
          ) {
            triggerSafetyYield(list);
          } else if (
            !isAutonomousRef.current &&
            manualForwardRef.current &&
            now >= yieldRef.current.cooldownUntil
          ) {
            manualForwardRef.current = false;
            yieldRef.current.cooldownUntil = now + 3000;
            sendVelocity(0, 0);
            setModeLabel("SAFETY STOP (PERSON)");
            addLog("⚠️ PERSON ahead — Manual forward halted (use Back/Left/Right to steer)");
            saveTelemetry("PERSON_YIELD", "Person detected by YOLO11 — manual forward safety stop", {
              detections: list,
            });
          }
        }
      } catch (e) {}
    });

    return () => {
      isCancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      clearManualTimers();
      clearYieldTimers();
      mapSub.unsubscribe();
      poseSub.unsubscribe();
      odomSub.unsubscribe();
      planSub.unsubscribe();
      yoloSub.unsubscribe();
      ros.close();
    };
  }, [reconnectCount]);

  
  const handleManualDrive = (linear, angular) => {
    clearManualTimers();
    clearYieldTimers();
    const wasAutonomous = isAutonomousRef.current;
    manualForwardRef.current = linear > 0;
    if (wasAutonomous) {
      isAutonomousRef.current = false;
      cancelNav2Goal();
      addLog("Manual override engaged — autonomous navigation cancelled");
    }
    setModeLabel("MANUAL OVERRIDE");
    sendVelocity(linear, angular);
    const delay = wasAutonomous ? 450 : 120;
    manualTimersRef.current.push(
      setTimeout(() => {
        if (!isAutonomousRef.current) sendVelocity(linear, angular);
      }, delay)
    );
  };

  const handleEmergencyStop = () => {
    clearManualTimers();
    clearYieldTimers();
    manualForwardRef.current = false;
    const wasAutonomous = isAutonomousRef.current;
    isAutonomousRef.current = false;
    if (wasAutonomous) {
      cancelNav2Goal();
    }
    sendVelocity(0, 0);
    [80, 160, 240, 320].forEach((ms) => {
      manualTimersRef.current.push(setTimeout(() => sendVelocity(0, 0), ms));
    });
    setModeLabel("STOPPED");
    addLog("Manual Emergency Stop pressed");
    saveTelemetry("MANUAL_STOP", "Manual Emergency Stop pressed");
  };

  const handleMapClick = (e) => {
    const canvas = canvasRef.current;
    const map = mapRef.current;
    if (!canvas || !map || !goalPubRef.current) return;

    const rect = canvas.getBoundingClientRect();
    const canvasAspect = canvas.width / canvas.height;
    const rectAspect = rect.width / rect.height;

    let renderWidth, renderHeight, offsetX, offsetY;
    if (rectAspect > canvasAspect) {
      renderHeight = rect.height;
      renderWidth = rect.height * canvasAspect;
      offsetX = (rect.width - renderWidth) / 2;
      offsetY = 0;
    } else {
      renderWidth = rect.width;
      renderHeight = rect.width / canvasAspect;
      offsetX = 0;
      offsetY = (rect.height - renderHeight) / 2;
    }

    const relX = e.clientX - rect.left - offsetX;
    const relY = e.clientY - rect.top - offsetY;

    if (relX < 0 || relX > renderWidth || relY < 0 || relY > renderHeight) return;

    clearManualTimers();
    clearYieldTimers();
    yieldRef.current.cooldownUntil = 0;

    const clickX = (relX / renderWidth) * canvas.width;
    const clickY = (relY / renderHeight) * canvas.height;

    const { height, resolution, origin } = map.info;
    const worldX = origin.position.x + clickX * resolution;
    const worldY = origin.position.y + (height - clickY) * resolution;

    goalMarkerRef.current = { x: worldX, y: worldY };
    setGoalCoords({ x: worldX, y: worldY });
    isAutonomousRef.current = true;
    setModeLabel("AUTONOMOUS NAV");
    renderCanvas();

    publishGoal(worldX, worldY);
    addLog(`Nav2 Goal sent -> X: ${worldX.toFixed(2)}m, Y: ${worldY.toFixed(2)}m`);
    saveTelemetry("GOAL_SENT", `Goal sent to (${worldX.toFixed(2)}m, ${worldY.toFixed(2)}m)`, {
      targetPose: { x: Number(worldX.toFixed(2)), y: Number(worldY.toFixed(2)) },
    });
  };

  return (
    <div style={styles.page}>
      <header style={styles.header}>
        <div>
          <h1 style={styles.title}>SEMANTIC NAV-BOT — Mission Control</h1>
          <p style={styles.subtitle}>Real-Time ROS 2 SLAM, Autonomous Nav2 & YOLO11 Vision</p>
        </div>
        <div style={styles.headerBadges}>
          <span
            style={{
              ...styles.badge,
              backgroundColor: yieldCountdown > 0 ? "#d97706" : "#334155",
            }}
          >
            {yieldCountdown > 0 ? `⏳ YIELDING (${yieldCountdown}s)` : `MODE: ${modeLabel}`}
          </span>
          <span style={{ ...styles.badge, backgroundColor: connected ? "#16a34a" : "#dc2626" }}>
            {connected ? "● ROS 2 CONNECTED" : "● DISCONNECTED"}
          </span>
        </div>
      </header>

      <div style={styles.grid}>
        <section style={styles.mapCard}>
          <div style={styles.cardHeader}>
            <span>Live SLAM Map (Click to set Target)</span>
            <span style={styles.metaText}>
              {mapStats ? `${mapStats.width}x${mapStats.height} @ ${mapStats.res}m/px` : "No map yet"}
            </span>
          </div>

          <div style={styles.canvasWrap}>
            {!mapStats && <div style={styles.placeholder}>{statusMsg}</div>}
            <canvas
              ref={canvasRef}
              onClick={handleMapClick}
              style={{ ...styles.canvas, display: mapStats ? "block" : "none" }}
            />
          </div>

          <div style={styles.telemetryBar}>
            <span>
              <strong>Robot Pose:</strong>{" "}
              {robotCoords.ready
                ? `X: ${robotCoords.x.toFixed(2)}m | Y: ${robotCoords.y.toFixed(2)}m | Yaw: ${(
                    (robotCoords.yaw * 180) /
                    Math.PI
                  ).toFixed(0)}°`
                : "Waiting for /pose..."}
            </span>
            <span>
              <strong>Active Target:</strong>{" "}
              {goalCoords ? `X: ${goalCoords.x.toFixed(2)}m, Y: ${goalCoords.y.toFixed(2)}m` : "None"}
            </span>
          </div>
        </section>

        <aside style={styles.sidebar}>
          <div style={styles.panel}>
            <h3 style={styles.panelTitle}>Manual Override</h3>
            <div style={styles.dpad}>
              <div />
              <button style={styles.btn} onClick={() => handleManualDrive(0.32, 0)}>▲ Fwd</button>
              <div />
              <button style={styles.btn} onClick={() => handleManualDrive(0, 0.50)}>◀ Left</button>
              <button
                style={{ ...styles.btn, backgroundColor: "#dc2626" }}
                onClick={handleEmergencyStop}
              >
                STOP
              </button>
              <button style={styles.btn} onClick={() => handleManualDrive(0, -0.50)}>Right ▶</button>
              <div />
              <button style={styles.btn} onClick={() => handleManualDrive(-0.32, 0)}>▼ Back</button>
              <div />
            </div>
          </div>

          <div style={styles.panel}>
            <div style={{ ...styles.rowBetween, marginBottom: "10px" }}>
              <h3 style={{ ...styles.panelTitle, margin: 0 }}>YOLO11 Semantic Vision</h3>
              <label style={styles.toggleLabel}>
                <input
                  type="checkbox"
                  checked={autoStopPerson}
                  onChange={(e) => setAutoStopPerson(e.target.checked)}
                />{" "}
                3s Auto-Yield
              </label>
            </div>
            {detections.length === 0 ? (
              <p style={styles.muted}>No active detections on /yolo/detections_json</p>
            ) : (
              <div style={styles.chipWrap}>
                {detections.map((d, i) => (
                  <span key={i} style={styles.chip}>
                    {d.name} ({d.score}%)
                  </span>
                ))}
              </div>
            )}
          </div>

          <div style={styles.panel}>
            <h3 style={styles.panelTitle}>Mission Telemetry Log</h3>
            <div style={styles.logBox}>
              {eventLog.length === 0 ? (
                <span style={styles.muted}>No events yet...</span>
              ) : (
                eventLog.map((line, i) => <div key={i}>{line}</div>)
              )}
            </div>
          </div>

          <div style={styles.panel}>
            <div style={{ ...styles.rowBetween, marginBottom: "10px" }}>
              <h3 style={{ ...styles.panelTitle, margin: 0 }}>
                MongoDB History ({dbConnected ? `${dbLogs.length} saved` : "Offline"})
              </h3>
              <button
                style={{ ...styles.btn, padding: "4px 10px", fontSize: "0.75rem", backgroundColor: "#475569" }}
                onClick={clearDbLogs}
              >
                Clear
              </button>
            </div>
            <div style={styles.logBox}>
              {dbLogs.length === 0 ? (
                <span style={styles.muted}>No records in MongoDB Atlas yet...</span>
              ) : (
                dbLogs.map((item) => (
                  <div key={item._id}>
                    [{new Date(item.createdAt).toLocaleTimeString()}] <strong>{item.eventType}</strong>:{" "}
                    {item.message}
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

const styles = {
  page: {
    minHeight: "100vh",
    backgroundColor: "#0f172a",
    color: "#f8fafc",
    fontFamily: "system-ui, -apple-system, sans-serif",
    padding: "16px 24px",
    boxSizing: "border-box",
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    borderBottom: "1px solid #334155",
    paddingBottom: "12px",
    marginBottom: "16px",
  },
  headerBadges: { display: "flex", gap: "10px", alignItems: "center" },
  title: { margin: 0, fontSize: "1.4rem", letterSpacing: "0.5px" },
  subtitle: { margin: "4px 0 0", color: "#94a3b8", fontSize: "0.85rem" },
  badge: {
    padding: "6px 14px",
    borderRadius: "999px",
    fontWeight: 700,
    fontSize: "0.8rem",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "2fr 1fr",
    gap: "16px",
  },
  mapCard: {
    backgroundColor: "#1e293b",
    borderRadius: "10px",
    padding: "14px",
    display: "flex",
    flexDirection: "column",
  },
  cardHeader: {
    display: "flex",
    justifyContent: "space-between",
    marginBottom: "10px",
    fontWeight: 600,
    fontSize: "0.95rem",
  },
  metaText: { color: "#94a3b8", fontSize: "0.8rem" },
  canvasWrap: {
    flex: 1,
    minHeight: "460px",
    backgroundColor: "#0b1120",
    borderRadius: "8px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    border: "1px solid #334155",
  },
  canvas: {
    width: "100%",
    height: "100%",
    maxHeight: "520px",
    objectFit: "contain",
    imageRendering: "pixelated",
    cursor: "crosshair",
  },
  placeholder: { color: "#94a3b8", fontSize: "0.95rem" },
  telemetryBar: {
    display: "flex",
    justifyContent: "space-between",
    marginTop: "10px",
    fontSize: "0.85rem",
    color: "#cbd5e1",
  },
  sidebar: { display: "flex", flexDirection: "column", gap: "14px" },
  panel: {
    backgroundColor: "#1e293b",
    borderRadius: "10px",
    padding: "14px",
  },
  panelTitle: { margin: "0 0 10px", fontSize: "0.95rem" },
  dpad: {
    display: "grid",
    gridTemplateColumns: "repeat(3, 1fr)",
    gap: "8px",
  },
  btn: {
    padding: "10px",
    backgroundColor: "#2563eb",
    color: "#fff",
    border: "none",
    borderRadius: "6px",
    fontWeight: 600,
    cursor: "pointer",
  },
  rowBetween: { display: "flex", justifyContent: "space-between", alignItems: "center" },
  toggleLabel: { fontSize: "0.8rem", color: "#cbd5e1", cursor: "pointer" },
  muted: { color: "#64748b", fontSize: "0.85rem", margin: 0 },
  chipWrap: { display: "flex", flexWrap: "wrap", gap: "6px" },
  chip: {
    backgroundColor: "#0284c7",
    padding: "4px 10px",
    borderRadius: "999px",
    fontSize: "0.8rem",
    fontWeight: 600,
  },
  logBox: {
    backgroundColor: "#0f172a",
    padding: "8px",
    borderRadius: "6px",
    height: "150px",
    overflowY: "auto",
    fontSize: "0.78rem",
    fontFamily: "monospace",
    color: "#94a3b8",
    lineHeight: 1.5,
  },
};
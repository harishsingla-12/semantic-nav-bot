# Semantic Nav-Bot — Autonomous Indoor Navigation & Human-Aware Yielding

An open-source autonomous indoor navigation system combining **ROS 2 Humble**, **SLAM Toolbox**, **Nav2**, **YOLOv11n** semantic vision, a **React.js Mission Control** dashboard, and **MongoDB Atlas** telemetry.

## Key Capabilities
- **Live 2D LiDAR SLAM:** Real-time occupancy grid mapping via `slam_toolbox` in Gazebo Classic (`turtlebot3_house`).
- **Autonomous Navigation (Nav2):** Click-to-navigate goal dispatching with doorway inflation tuning (`0.35m`), dynamic `/scan` obstacle avoidance, and stall recovery.
- **YOLO11n Human-Aware Safety Yield:** Detects pedestrians in real time, halts for a 3-second safety yield, logs `PERSON_YIELD`, and computes a collision-free bypass path.
- **Mission Control & Cloud Telemetry:** WebSocket (`rosbridge_server`) dashboard with instant emergency override and persistent MongoDB Atlas event logging (`GOAL_SENT`, `PERSON_YIELD`, `MANUAL_STOP`, `ARRIVED`).

## Tech Stack
- **Robotics & Simulation:** ROS 2 Humble, Gazebo Classic, TurtleBot3 Waffle, SLAM Toolbox, Nav2
- **Computer Vision:** Python, Ultralytics YOLOv11n, OpenCV, PyTorch
- **Web & Telemetry:** React.js, Node.js, Express, `roslibjs`, `rosbridge_server`, MongoDB Atlas

## Quick Start (WSL2 / Ubuntu 22.04)
1. Install ROS 2 Humble, `slam_toolbox`, `navigation2`, `rosbridge_server`, and Python dependencies (`ultralytics`, `opencv-python`).
2. Run `npm install` inside `web_dashboard/backend` and `web_dashboard/ros2-react-app`.
3. Create `web_dashboard/backend/.env` with `MONGO_URI=<your_mongodb_atlas_uri>`.
4. Launch the full stack:
   ```bash
   chmod +x start_demo.sh
   ./start_demo.sh
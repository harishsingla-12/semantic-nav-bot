
set -e

LOG_DIR="$HOME/capstone_project/logs"
mkdir -p "$LOG_DIR"


source /opt/ros/humble/setup.bash
if [ -f "$HOME/capstone_project/ros2_ws/install/setup.bash" ]; then
  source "$HOME/capstone_project/ros2_ws/install/setup.bash"
fi
export TURTLEBOT3_MODEL=waffle

PIDS=()

cleanup() {
  echo ""
  echo "Stopping all Semantic Nav-Bot processes..."
  for pid in "${PIDS[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  killall -9 gzserver gzclient 2>/dev/null || true
  echo "Clean shutdown complete."
  exit 0
}
trap cleanup SIGINT SIGTERM

echo "[1/7] Clearing any leftover Gazebo processes..."
killall -9 gzserver gzclient 2>/dev/null || true

echo "[2/7] Launching Gazebo House World (TurtleBot3 Waffle)..."
ros2 launch turtlebot3_gazebo turtlebot3_house.launch.py > "$LOG_DIR/gazebo.log" 2>&1 &
PIDS+=($!)

echo "      Waiting for Gazebo simulation topics (/scan)..."
for i in $(seq 1 30); do
  if ros2 topic list 2>/dev/null | grep -q "^/scan$"; then
    echo "      Gazebo is ready!"
    break
  fi
  sleep 1
done

echo "[3/7] Launching SLAM Toolbox..."
ros2 launch slam_toolbox online_async_launch.py use_sim_time:=true > "$LOG_DIR/slam.log" 2>&1 &
PIDS+=($!)
sleep 4

echo "[4/7] Launching Tuned Nav2..."
ros2 launch nav2_bringup navigation_launch.py use_sim_time:=True params_file:=/home/harish/capstone_project/my_nav2_params.yaml > "$LOG_DIR/nav2.log" 2>&1 &
PIDS+=($!)
sleep 5

echo "[5/7] Launching Rosbridge WebSocket (port 9090)..."
ros2 launch rosbridge_server rosbridge_websocket_launch.xml > "$LOG_DIR/rosbridge.log" 2>&1 &
PIDS+=($!)
sleep 2

echo "[6/7] Launching YOLO11 Vision Node (2 threads, 2 Hz)..."
python3 "$HOME/capstone_project/yolo_node.py" > "$LOG_DIR/yolo.log" 2>&1 &
PIDS+=($!)

echo "[7/7] Launching MongoDB Backend (5000) & React Dashboard (3000)..."
(cd "$HOME/capstone_project/web_dashboard/backend" && node server.js) > "$LOG_DIR/backend.log" 2>&1 &
PIDS+=($!)
(cd "$HOME/capstone_project/web_dashboard/ros2-react-app" && BROWSER=none npm start) > "$LOG_DIR/react.log" 2>&1 &
PIDS+=($!)

echo ""
echo "=========================================================="
echo " ALL SERVICES STARTED!"
echo " Dashboard : http://localhost:3000"
echo " Logs      : $LOG_DIR/*.log"
echo " Stop All  : Press Ctrl + C in this terminal"
echo "=========================================================="

wait

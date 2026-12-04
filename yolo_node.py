import json
import time
import numpy as np
import torch
import rclpy
from rclpy.node import Node
from rclpy.qos import QoSProfile, ReliabilityPolicy, HistoryPolicy
from sensor_msgs.msg import Image
from std_msgs.msg import String
from ultralytics import YOLO

torch.set_num_threads(2)

class SimpleYoloNode(Node):
    def __init__(self):
        super().__init__('simple_yolo_node')
        self.model = YOLO('yolo11n.pt')
        self.pub = self.create_publisher(String, '/yolo/detections_json', 10)
        self.debug_pub = self.create_publisher(Image, '/yolo/debug_image', 1)
        qos = QoSProfile(
            reliability=ReliabilityPolicy.BEST_EFFORT,
            history=HistoryPolicy.KEEP_LAST,
            depth=1
        )
        self.sub = self.create_subscription(Image, '/camera/image_raw', self.cb, qos)
        self.last_run = 0.0
        self.get_logger().info('YOLO11 Ready (conf=0.55, proximity filter ON)')

    def cb(self, msg):
        now = time.monotonic()
        if now - self.last_run < 0.5:
            return
        self.last_run = now

        img = np.frombuffer(msg.data, dtype=np.uint8).reshape(msg.height, msg.width, -1)
        if msg.encoding == 'rgb8':
            img = img[:, :, ::-1].copy()

        results = self.model(img, imgsz=320, conf=0.55, verbose=False)[0]
        detections = []
        for box in results.boxes:
            cls_id = int(box.cls[0])
            name = self.model.names[cls_id]
            score = round(float(box.conf[0]) * 100, 1)
            _, y1, _, y2 = box.xyxy[0].tolist()
            h_ratio = (y2 - y1) / float(msg.height)

           
            if name == 'person' and h_ratio < 0.28:
                continue

            detections.append({'name': name, 'score': score})

        out = String()
        out.data = json.dumps(detections)
        self.pub.publish(out)
        if detections:
            self.get_logger().info(f'Detected: {detections}')

       
        if self.debug_pub.get_subscription_count() > 0:
            annotated = np.ascontiguousarray(results.plot(), dtype=np.uint8)
            dbg = Image()
            dbg.header = msg.header
            dbg.height, dbg.width = annotated.shape[:2]
            dbg.encoding = 'bgr8'
            dbg.step = dbg.width * 3
            dbg.data = annotated.tobytes()
            self.debug_pub.publish(dbg)

rclpy.init()
rclpy.spin(SimpleYoloNode())
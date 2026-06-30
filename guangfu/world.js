// world.js — 构建数字孪生场景：地形、光伏阵列、补给站、装饰
import * as THREE from 'three';

/** 构建天空盒（程序化渐变） */
export function buildSky(scene) {
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(800, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        topColor: { value: new THREE.Color(0x1a3a5c) },
        bottomColor: { value: new THREE.Color(0xe8a878) },
        offset: { value: 60 },
        exponent: { value: 0.7 }
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 bottomColor;
        uniform float offset;
        uniform float exponent;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos + offset).y;
          gl_FragColor = vec4(mix(bottomColor, topColor, max(pow(max(h,0.0), exponent), 0.0)), 1.0);
        }`
    })
  );
  scene.add(sky);
  return sky;
}

/** 构建戈壁地面，带细微高低起伏 */
export function buildGround(scene) {
  const size = 600;
  const seg = 120;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const r = Math.sqrt(x * x + z * z);
    if (r > 80) {
      pos.setY(i, Math.sin(x * 0.04) * 0.6 + Math.cos(z * 0.05) * 0.5 + (Math.random() - 0.5) * 0.4);
    }
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: 0xb89970,
    roughness: 0.95,
    metalness: 0
  });
  const ground = new THREE.Mesh(geo, mat);
  ground.receiveShadow = true;
  scene.add(ground);

  // 远山剪影
  const ringGeo = new THREE.RingGeometry(220, 380, 64, 1);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x8a6f4f, transparent: true, opacity: 0.4 });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.y = 0.1;
  scene.add(ring);

  return ground;
}

/** 构建光伏阵列。返回 { panels, rows, zones, group } */
export function buildSolarFarm(scene, config) {
  const { zones, rowsPerZone, panelsPerRow, panelWidth, panelHeight, aisleWidth, tiltDeg, zoneGap } = config;
  const tilt = THREE.MathUtils.degToRad(tiltDeg);

  const group = new THREE.Group();
  scene.add(group);

  const panels = [];
  const rows = [];
  const zoneList = [];

  // 行间步长：单排底面投影宽 + 通道
  const rowFootprint = panelHeight * Math.cos(tilt); // 板倾斜后 ground 投影
  const rowStep = rowFootprint + aisleWidth;
  const panelStep = panelWidth + 0.05;

  // 整体居中
  const totalRowsHalf = (rowsPerZone * rowStep) / 2;
  const totalPanelsHalf = (panelsPerRow * panelStep) / 2;

  for (let z = 0; z < zones; z++) {
    const zoneId = String.fromCharCode(65 + z); // A, B, C
    const zoneOffsetX = (z - (zones - 1) / 2) * (panelsPerRow * panelStep + zoneGap);
    const zoneObj = { id: zoneId, rows: [], offsetX: zoneOffsetX };
    zoneList.push(zoneObj);

    for (let r = 0; r < rowsPerZone; r++) {
      const rowZ = r * rowStep - totalRowsHalf + rowStep / 2;
      const rowObj = {
        zoneId,
        index: r,
        rowId: `${zoneId}-R${String(r + 1).padStart(2, '0')}`,
        z: rowZ,
        zoneOffsetX,
        panels: [],
        // 通道在板的"前方"(z+方向)，通道中心 z
        aisleZ: rowZ + rowFootprint / 2 + aisleWidth / 2,
        aisleSide: 1
      };

      for (let p = 0; p < panelsPerRow; p++) {
        const px = p * panelStep - totalPanelsHalf + panelStep / 2 + zoneOffsetX;
        const panel = createPanel(panelWidth, panelHeight, tilt);
        panel.position.set(px, 0, rowZ);
        Object.assign(panel.userData, {
          type: 'panel',
          panelId: `${rowObj.rowId}-P${String(p + 1).padStart(2, '0')}`,
          rowId: rowObj.rowId,
          zoneId,
          state: 'dust', // dust | heavy | cleaning | clean
          aislePos: new THREE.Vector3(px, 0, rowObj.aisleZ)
        });
        // 随机重污染分布
        if (Math.random() < 0.08) panel.userData.state = 'heavy';
        applyPanelState(panel);
        group.add(panel);
        panels.push(panel);
        rowObj.panels.push(panel);
      }
      rows.push(rowObj);
      zoneObj.rows.push(rowObj);

      // 行号牌
      const label = makeRowLabel(rowObj.rowId);
      label.position.set(zoneOffsetX - totalPanelsHalf - 1.4, 1.2, rowZ);
      group.add(label);
    }
  }

  return { panels, rows, zones: zoneList, group };
}

/** 共享的光伏电池片纹理（只生成一次） */
let _pvCellTexture = null;
function getPVCellTexture() {
  if (_pvCellTexture) return _pvCellTexture;
  const c = document.createElement('canvas');
  c.width = 660; c.height = 396; // 约 1650x990 比例
  const ctx = c.getContext('2d');
  // 背景：深蓝紫色渐变模拟 AR 涂层
  const grad = ctx.createLinearGradient(0, 0, c.width, c.height);
  grad.addColorStop(0, '#1d2a48');
  grad.addColorStop(0.5, '#243a66');
  grad.addColorStop(1, '#1a2540');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, c.width, c.height);

  // 6 x 10 电池片
  const cols = 10, rows = 6;
  const margin = 18;
  const cellW = (c.width - margin * 2) / cols;
  const cellH = (c.height - margin * 2) / rows;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const x = margin + col * cellW;
      const y = margin + r * cellH;
      // 片主色
      ctx.fillStyle = '#2b446e';
      ctx.fillRect(x + 2, y + 2, cellW - 4, cellH - 4);
      // 内部高光十字
      ctx.fillStyle = 'rgba(255,255,255,0.04)';
      ctx.fillRect(x + cellW / 2 - 0.5, y + 2, 1, cellH - 4);
      ctx.fillRect(x + 2, y + cellH / 2 - 0.5, cellW - 4, 1);
      // 四角倒角粘贴
      ctx.fillStyle = '#101a30';
      [[x+2,y+2],[x+cellW-6,y+2],[x+2,y+cellH-6],[x+cellW-6,y+cellH-6]].forEach(([px,py])=>{
        ctx.fillRect(px, py, 4, 4);
      });
    }
  }
  // 纵向汇流条(银色 busbar)
  ctx.fillStyle = '#c8d0d8';
  for (let col = 0; col < cols; col++) {
    const cx = margin + col * cellW + cellW / 2;
    for (const dy of [-cellH * 0.22, cellH * 0.22]) {
      ctx.fillRect(cx - 1, margin, 1.5, c.height - margin * 2);
    }
  }
  // 横向分组细线
  ctx.strokeStyle = 'rgba(180,200,230,0.15)';
  ctx.lineWidth = 1;
  for (let r = 1; r < rows; r++) {
    ctx.beginPath();
    ctx.moveTo(margin, margin + r * cellH);
    ctx.lineTo(c.width - margin, margin + r * cellH);
    ctx.stroke();
  }
  // 外边铝框内侧高光
  ctx.strokeStyle = '#8aa0b6';
  ctx.lineWidth = 3;
  ctx.strokeRect(margin - 4, margin - 4, c.width - (margin - 4) * 2, c.height - (margin - 4) * 2);

  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  _pvCellTexture = tex;
  return tex;
}

/** 共享灰尘贴图（二次贴图 overlay） */
let _dustTexture = null;
function getDustTexture() {
  if (_dustTexture) return _dustTexture;
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 256, 256);
  // 多层随机点状灰尘斑块
  for (let i = 0; i < 1200; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const r = Math.random() * 18 + 4;
    const a = Math.random() * 0.55;
    ctx.fillStyle = `rgba(210,180,130,${a})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  _dustTexture = tex;
  return tex;
}

/** 创建单块光伏板（高质量版） */
function createPanel(w, h, tilt) {
  const grp = new THREE.Group();

  // 板面：带电池片纹理
  const panelGeo = new THREE.PlaneGeometry(w, h);
  const panelMat = new THREE.MeshStandardMaterial({
    map: getPVCellTexture(),
    color: 0xffffff,
    roughness: 0.35,
    metalness: 0.45,
    envMapIntensity: 0.8,
    side: THREE.DoubleSide
  });
  const panel = new THREE.Mesh(panelGeo, panelMat);
  panel.rotation.x = -Math.PI / 2 + tilt;
  panel.position.y = h * Math.sin(tilt) / 2 + 1.39;
  panel.position.z = -h * Math.cos(tilt) * 0.0;
  panel.castShadow = true;
  panel.receiveShadow = true;
  grp.add(panel);

  // 不保留任何金属杆/边框、立柱、支撑 —— 仅面板本体
  const placeFrame = () => {};
  placeFrame();


  // 支架立柱 —— 在数字孪生展示中隐藏（保证面板上方无任何遮挡）
  // 原原型设计包含后高柱/前矮柱/斜拉，在实际产品中会保留，仅可视化层面隐藏

  // 地面间距阴影帮手：轻微影子圈（在街道外观上不问）
  // （交由 sun.castShadow 自动生成）

  grp.userData.panelMesh = panel;
  grp.userData.frameMeshes = [];
  return grp;
}

/** 根据 state 更新外观：保留电池片纹理，通过 color tint + emissive 表达状态 */
export function applyPanelState(panel) {
  const s = panel.userData.state;
  const p = panel.userData.panelMesh;
  if (!p) return;
  // 保证总是使用电池片贴图作为基底
  if (!p.material.map) p.material.map = getPVCellTexture();
  switch (s) {
    case 'dust':
      p.material.color.setHex(0xb8a780); // 淡黄泥色 tint→ 涩涩的哑面
      p.material.emissive.setHex(0x000000);
      p.material.roughness = 0.85;
      p.material.metalness = 0.15;
      break;
    case 'heavy':
      p.material.color.setHex(0x7a5a3a); // 重色尘土
      p.material.emissive.setHex(0x000000);
      p.material.roughness = 0.95;
      p.material.metalness = 0.08;
      break;
    case 'cleaning':
      p.material.color.setHex(0xfff1aa); // 温黄高光（清洗中）
      p.material.emissive.setHex(0x3a2a05);
      p.material.roughness = 0.4;
      p.material.metalness = 0.5;
      break;
    case 'clean':
      p.material.color.setHex(0x8fc8ff); // 干净反光的冷蓝
      p.material.emissive.setHex(0x081a30);
      p.material.roughness = 0.28;
      p.material.metalness = 0.6;
      break;
  }
  p.material.needsUpdate = true;
}

function makeRowLabel(text) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(10,16,24,0.85)';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = '#ff8a3d';
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#ff8a3d';
  ctx.font = 'bold 36px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c.width / 2, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
  sp.scale.set(2, 0.5, 1);
  return sp;
}

/** 构建补给站：充电 / 补水 / 清洁剂 */
export function buildStations(scene, positions) {
  const stations = {};
  const types = [
    { key: 'charge', label: '充电站', color: 0xfbbf24, icon: '⚡' },
    { key: 'water', label: '补水站', color: 0x3b82f6, icon: '💧' },
    { key: 'detergent', label: '清洁剂站', color: 0xa78bfa, icon: '🧴' }
  ];
  types.forEach((t, i) => {
    const pos = positions[i];
    const grp = new THREE.Group();
    // 平台
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(4, 0.2, 4),
      new THREE.MeshStandardMaterial({ color: 0x222a36, roughness: 0.6 })
    );
    base.position.y = 0.1;
    grp.add(base);
    // 立柱
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.15, 0.2, 3.6),
      new THREE.MeshStandardMaterial({ color: t.color, emissive: t.color, emissiveIntensity: 0.4 })
    );
    pole.position.y = 1.8;
    grp.add(pole);
    // 顶灯
    const top = new THREE.Mesh(
      new THREE.SphereGeometry(0.35, 16, 12),
      new THREE.MeshStandardMaterial({ color: t.color, emissive: t.color, emissiveIntensity: 1.2 })
    );
    top.position.y = 3.7;
    grp.add(top);
    // 标牌
    const label = makeStationLabel(t.label, t.color);
    label.position.set(0, 4.4, 0);
    grp.add(label);

    grp.position.set(pos.x, 0, pos.z);
    grp.userData = { type: 'station', stationType: t.key, label: t.label, dockPos: new THREE.Vector3(pos.x, 0, pos.z + 2.2) };
    scene.add(grp);
    stations[t.key] = grp;
  });
  return stations;
}

function makeStationLabel(text, hex) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const ctx = c.getContext('2d');
  const colorStr = '#' + hex.toString(16).padStart(6, '0');
  ctx.fillStyle = 'rgba(10,16,24,0.9)';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = colorStr;
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, c.width, c.height);
  ctx.fillStyle = colorStr;
  ctx.font = 'bold 30px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c.width / 2, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
  sp.scale.set(3, 0.75, 1);
  return sp;
}

/** 创建履带式机器人模型 */
export function createRobot(color = 0xff8a3d, name = 'V1', vehCfg = {}) {
  const vLen = vehCfg.length || 2.2;
  const vWid = vehCfg.width || 1.4;
  const vHgt = vehCfg.height || 0.85;
  const brushCfg = vehCfg.brush || {};
  const brushDia = (brushCfg.diameter || 400) / 1000; // mm→m
  const brushWid = Math.max(vWid * 0.68, 0.5);
  const armCfg = vehCfg.arm || {};

  const robot = new THREE.Group();
  robot.userData = { name, type: 'robot' };

  const orange = new THREE.MeshStandardMaterial({ color, metalness: 0.5, roughness: 0.4 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, metalness: 0.3, roughness: 0.7 });
  const gray = new THREE.MeshStandardMaterial({ color: 0x666666, metalness: 0.6, roughness: 0.4 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x4ec0ff, metalness: 0.2, roughness: 0.1, transparent: true, opacity: 0.6 });

  // 履带 (左/右)
  const trackZ = vWid / 2 - 0.15;
  for (const side of [-trackZ, trackZ]) {
    const track = new THREE.Mesh(new THREE.BoxGeometry(vLen, 0.45, 0.35), dark);
    track.position.set(0, 0.32, side);
    robot.add(track);
    // 导向轮
    for (const x of [-vLen * 0.43, vLen * 0.43]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.4, 16), gray);
      w.rotation.x = Math.PI / 2;
      w.position.set(x, 0.32, side);
      robot.add(w);
    }
    // 承重轮
    for (let i = -1; i <= 1; i++) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.32, 12), gray);
      w.rotation.x = Math.PI / 2;
      w.position.set(i * (vLen * 0.22), 0.22, side);
      robot.add(w);
    }
  }

  // 底盘
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(vLen, 0.25, vWid), dark);
  chassis.position.y = 0.7;
  robot.add(chassis);

  // 水箱车体（橙色）
  const bodyH = vHgt;
  const body = new THREE.Mesh(new THREE.BoxGeometry(vLen * 0.9, bodyH, vWid * 0.86), orange);
  body.position.y = 0.83 + bodyH / 2;
  robot.add(body);

  // 装饰条
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(vLen * 0.93, 0.08, vWid * 0.87), dark);
  stripe.position.y = 0.83;
  robot.add(stripe);

  // 编号灯条
  const idLight = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.18, vWid * 0.87), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.8 }));
  idLight.position.set(vLen * 0.22, 0.83 + bodyH + 0.05, 0);
  robot.add(idLight);

  // 顶部传感器组（视觉/激光雷达）
  const lidar = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.18, 16), gray);
  lidar.position.set(-vLen * 0.22, 0.83 + bodyH + 0.25, 0);
  robot.add(lidar);
  const lidarTop = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.22, 0.06, 16), new THREE.MeshStandardMaterial({ color: 0x4ec0ff, emissive: 0x4ec0ff, emissiveIntensity: 0.6 }));
  lidarTop.position.set(-vLen * 0.22, 0.83 + bodyH + 0.37, 0);
  robot.add(lidarTop);

  // 警示灯（旋转光）
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.22, 12), new THREE.MeshStandardMaterial({ color: 0xff3333, emissive: 0xff3333, emissiveIntensity: 1.0 }));
  beacon.position.set(vLen * 0.3, 0.83 + bodyH + 0.25, 0);
  robot.add(beacon);
  robot.userData.beacon = beacon;

  // 天线
  const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.6), gray);
  ant.position.set(vLen * 0.3, 0.83 + bodyH + 0.58, vWid * 0.28);
  robot.add(ant);

  // 摄像头
  const cam = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.12), glass);
  cam.position.set(vLen * 0.45, 0.83 + bodyH * 0.6, 0);
  robot.add(cam);

  // 三节机械臂（侧面） — 使用 Pivot 嵌套实现关节
  const armRoot = new THREE.Group();
  const armZ = vWid / 2 + 0.05;
  armRoot.position.set(0, 0.83 + bodyH, 0.55); // 装在车体侧上方，默认+z侧
  armRoot.visible = false; // 默认隐藏，仅清扫时显现
  robot.add(armRoot);

  const armScale = (armCfg.radius || 1.8) / 1.8; // 相对1.8m的缩放
  const seg1 = new THREE.Group();
  armRoot.add(seg1);
  const arm1 = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.0 * armScale, 0.16), orange);
  arm1.position.set(0, 0.5 * armScale, 0);
  seg1.add(arm1);

  const seg2 = new THREE.Group();
  seg2.position.set(0, 1.0 * armScale);
  seg1.add(seg2);
  const arm2Cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.9 * armScale), orange);
  arm2Cyl.position.set(0, 0.45 * armScale, 0);
  seg2.add(arm2Cyl);

  const seg3 = new THREE.Group();
  seg3.position.set(0, 0.9 * armScale);
  seg2.add(seg3);
  const arm3 = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.6 * armScale), orange);
  arm3.position.set(0, 0.3 * armScale, 0);
  seg3.add(arm3);

  // 末端清扫刷
  const brushHolder = new THREE.Group();
  brushHolder.position.set(0, 0.6 * armScale, 0);
  seg3.add(brushHolder);

  const brushAxle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, brushWid + 0.1, 12), gray);
  brushAxle.rotation.z = Math.PI / 2;
  brushHolder.add(brushAxle);

  const brush = new THREE.Mesh(
    new THREE.CylinderGeometry(brushDia / 2, brushDia / 2, brushWid, 16),
    new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.95 })
  );
  brush.rotation.z = Math.PI / 2;
  brushHolder.add(brush);

  // 喷雾粒子占位（小球）
  const spray = new THREE.Mesh(
    new THREE.SphereGeometry(0.25, 12, 8),
    new THREE.MeshBasicMaterial({ color: 0x9ddcff, transparent: true, opacity: 0.0 })
  );
  spray.position.set(0, 0, 0);
  brushHolder.add(spray);

  // 暴露关节
  robot.userData.joints = { armRoot, seg1, seg2, seg3, brush, brushHolder, spray };

  // 红外探测扇形
  const irGeo = new THREE.ConeGeometry(2.5, 5, 16, 1, true);
  irGeo.translate(0, -2.5, 0);
  irGeo.rotateX(Math.PI / 2);
  const irMat = new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.08, side: THREE.DoubleSide });
  const irCone = new THREE.Mesh(irGeo, irMat);
  irCone.position.set(vLen * 0.5, 0.83 + bodyH * 0.6, 0);
  robot.add(irCone);
  robot.userData.irCone = irCone;

  // 名称标牌
  const tag = makeRobotTag(name, color);
  tag.position.set(0, 0.83 + bodyH + 0.7 + armScale * 0.5, 0);
  robot.add(tag);
  robot.userData.tag = tag;

  return robot;
}

function makeRobotTag(text, hex) {
  const c = document.createElement('canvas');
  c.width = 192; c.height = 56;
  const ctx = c.getContext('2d');
  const colorStr = '#' + hex.toString(16).padStart(6, '0');
  ctx.fillStyle = 'rgba(10,16,24,0.95)';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = colorStr;
  ctx.lineWidth = 3;
  ctx.strokeRect(0, 0, c.width, c.height);
  ctx.fillStyle = colorStr;
  ctx.font = 'bold 26px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c.width / 2, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sp.scale.set(2.2, 0.65, 1);
  return sp;
}

/** 简易"活物"模型（红外热源） */
export function createCreature() {
  const grp = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(0.35, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0xc88a55, emissive: 0x442200, emissiveIntensity: 0.5 })
  );
  body.position.y = 0.35;
  grp.add(body);
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0xc88a55 })
  );
  head.position.set(0.32, 0.55, 0);
  grp.add(head);
  // 红外热环
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.5, 0.7, 24),
    new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.5, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.05;
  grp.add(ring);
  grp.userData = { type: 'creature', ring };
  return grp;
}

/** 构建红色禁行区域：在每个光伏板排下方绘制红色半透明区域 + 边框 */
export function buildNoGoZones(scene, farm, config) {
  const { panelWidth, panelHeight, tiltDeg } = config;
  const tilt = THREE.MathUtils.degToRad(tiltDeg);
  const rowFootprint = panelHeight * Math.cos(tilt);
  const noGoGroup = new THREE.Group();
  noGoGroup.name = 'noGoZones';

  const fillMat = new THREE.MeshBasicMaterial({
    color: 0xef4444,
    transparent: true,
    opacity: 0.13,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  const borderMat = new THREE.LineBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.5 });

  for (const row of farm.rows) {
    const xs = row.panels.map(p => p.position.x);
    const minX = Math.min(...xs) - panelWidth / 2 - 0.15;
    const maxX = Math.max(...xs) + panelWidth / 2 + 0.15;
    const z1 = row.z - 0.3;
    const z2 = row.z + rowFootprint + 0.3;

    // 红色半透明填充
    const geo = new THREE.PlaneGeometry(maxX - minX, z2 - z1);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, fillMat);
    mesh.position.set((minX + maxX) / 2, 0.04, (z1 + z2) / 2);
    noGoGroup.add(mesh);

    // 红色边框线
    const borderGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(minX, 0.05, z1),
      new THREE.Vector3(maxX, 0.05, z1),
      new THREE.Vector3(maxX, 0.05, z2),
      new THREE.Vector3(minX, 0.05, z2),
      new THREE.Vector3(minX, 0.05, z1),
    ]);
    noGoGroup.add(new THREE.Line(borderGeo, borderMat));

    // 禁行标识斜线纹理（增强辨识度）
    const diagMat = new THREE.LineBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.25 });
    const step = 1.8;
    for (let x = minX; x < maxX; x += step) {
      const dGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(x, 0.045, z1),
        new THREE.Vector3(Math.min(x + step, maxX), 0.045, z2),
      ]);
      noGoGroup.add(new THREE.Line(dGeo, diagMat));
    }
  }

  scene.add(noGoGroup);
  return noGoGroup;
}

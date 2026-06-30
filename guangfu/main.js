// main.js — 主入口：Three.js 场景装配、相机模式、动画循环、UI 事件绑定
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  buildSky, buildGround, buildSolarFarm, buildStations,
  createRobot, createCreature, applyPanelState, buildNoGoZones
} from './world.js';
import { Simulation, Vehicle, VEHICLE_COLORS } from './sim.js';
import * as UI from './ui.js';

/* ============ 1. Three.js 基础 ============ */
const viewport = document.getElementById('viewport');
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xc8a878, 120, 450);

const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.5, 1500);
camera.position.set(60, 55, 80);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
viewport.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.target.set(0, 0, 0);
controls.maxPolarAngle = Math.PI / 2.05;
controls.minDistance = 5;
controls.maxDistance = 220;

/* ============ 2. 灯光 ============ */
const sun = new THREE.DirectionalLight(0xffeacc, 1.4);
sun.position.set(60, 120, 50);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 300;
sun.shadow.camera.left = -80;
sun.shadow.camera.right = 80;
sun.shadow.camera.top = 80;
sun.shadow.camera.bottom = -80;
scene.add(sun);

scene.add(new THREE.HemisphereLight(0xb8d4ff, 0xa07a55, 0.55));
scene.add(new THREE.AmbientLight(0xffffff, 0.18));

/* ============ 3. 场景构建 ============ */
buildSky(scene);
buildGround(scene);

// 初始场景构建（由 buildSceneFromConfig 完成）

// 活物（默认隐藏）
const creature = createCreature();
scene.add(creature);

/* ============ 4. 仿真控制器 ============ */
let sim = new Simulation(scene, null, { stations: null, creature });
sim.onLog = UI.log;
sim.onEvent = (e) => {
  if (e.type === 'alert') UI.alertBanner(e.text, e.level);
};

UI.log('【RTK】定位服务在线 · 北斗+GPS 双频 · 厘米级精度 ✓', 'ok');
UI.log('【感知】激光雷达 / 双目视觉 / 红外热成像 / IMU / 轮速里程计 已就绪', 'info');
UI.log('【AI】云端大模型(豆包) ↔ 车端小模型(OpenClaw) 双向链路就绪', 'ai');

/* ============ 5. 场景配置 & 重建 ============ */
let running = false;
let camMode = 'overview';
let selectedVehicle = null;

const DEFAULT_CFG = {
  zones: 2, rowsPerZone: 7, panelsPerRow: 8,
  panelWidth: 1.65, panelHeight: 0.99, aisleWidth: 2.4, tiltDeg: 25, zoneGap: 4,
  vehLen: 2.2, vehWid: 1.4, vehHgt: 0.85, speed: 4.5,
  armRadius: 1.8, armBase: 0, armSeg1: 30, armSeg2: -45, armSpeed: 10,
  brushDia: 400, brushLen: 150, brushRPM: 600, brushForce: 10
};
let sceneCfg = { ...DEFAULT_CFG };

// 场景对象引用（重建时需要清理）
let farm, noGoGroup, aisleStripGroup, stations;

function buildSceneFromConfig() {
  // 1. 清除旧场景对象
  if (farm) { scene.remove(farm.group); disposeGroup(farm.group); }
  if (noGoGroup) { scene.remove(noGoGroup); disposeGroup(noGoGroup); }
  if (aisleStripGroup) { scene.remove(aisleStripGroup); disposeGroup(aisleStripGroup); }
  if (stations) { Object.values(stations).forEach(s => { scene.remove(s); disposeGroup(s); }); }

  // 清除所有车辆
  for (const v of [...sim.vehicles]) {
    scene.remove(v.group);
    disposeGroup(v.group);
    const pl = sim.pathLines.get(v.id);
    if (pl) {
      [pl.mainLine, pl.supplyLine, pl.trailLine, pl.bpMarker].forEach(o => { scene.remove(o); o.geometry?.dispose(); });
      sim.pathLines.delete(v.id);
    }
  }
  sim.vehicles = [];

  // 2. 重建光伏阵列
  farm = buildSolarFarm(scene, {
    zones: sceneCfg.zones,
    rowsPerZone: sceneCfg.rowsPerZone,
    panelsPerRow: sceneCfg.panelsPerRow,
    panelWidth: sceneCfg.panelWidth,
    panelHeight: sceneCfg.panelHeight,
    aisleWidth: sceneCfg.aisleWidth,
    tiltDeg: sceneCfg.tiltDeg,
    zoneGap: sceneCfg.zoneGap
  });
  sim.world = farm;
  sim._farmBounds = null;
  sim._aisleZList = null;
  sim._zoneBounds = null;

  // 3. 重建禁行区
  noGoGroup = buildNoGoZones(scene, farm, {
    panelWidth: sceneCfg.panelWidth,
    panelHeight: sceneCfg.panelHeight,
    tiltDeg: sceneCfg.tiltDeg
  });

  // 4. 重建补给站（位置随阵列大小调整）
  const bounds = sim.getFarmBounds();
  const sx = bounds.maxX + 5;
  const sz = bounds.maxZ + 2;
  stations = buildStations(scene, [
    { x: sx, z: -sz }, { x: sx + 6, z: -sz }, { x: sx + 12, z: -sz }
  ]);
  sim.stations = stations;

  // 5. 重建通道地标
  aisleStripGroup = addAisleStrips(scene, farm);

  // 6. 清除仿真缓存（已在步骤2中清除）

  // 7. 重新生成车辆
  spawnVehicle(0);

  // 8. 重置仿真状态
  sim.paused = false;
  sim.elapsed = 0;
  running = false;
  selectedVehicle = sim.vehicles[0];

  UI.log(`【系统】场景已重建: ${sceneCfg.zones}区 × ${sceneCfg.rowsPerZone}排 × ${sceneCfg.panelsPerRow}列 = ${farm.panels.length}块板`, 'ok');
}

function disposeGroup(obj) {
  obj.traverse(child => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
      else child.material.dispose();
    }
  });
}

function getVehicleConfig() {
  return {
    length: sceneCfg.vehLen,
    width: sceneCfg.vehWid,
    height: sceneCfg.vehHgt,
    arm: { radius: sceneCfg.armRadius },
    brush: { diameter: sceneCfg.brushDia }
  };
}

function spawnVehicle(idx) {
  const color = VEHICLE_COLORS[idx % VEHICLE_COLORS.length];
  const name = `${idx + 1}号车`;
  const robot = createRobot(color, name, getVehicleConfig());
  // 起始位置：左侧入口
  const bounds = sim.getFarmBounds();
  robot.position.set(bounds.minX - 5, 0, bounds.minZ - 3 + idx * 6);
  robot.rotation.y = Math.PI / 2;
  scene.add(robot);
  const v = new Vehicle('v' + (idx + 1), name, color, scene, robot);
  v.speed = sceneCfg.speed;
  sim.addVehicle(v);
  sim.planForVehicle(v);
  return v;
}

// 初始构建
buildSceneFromConfig();

/* ============ 6. UI 事件绑定 ============ */

document.getElementById('btnStart').onclick = () => {
  running = true;
  sim.paused = false;
  // 让所有 idle 车进入工作
  sim.vehicles.forEach(v => { if (v.state === 'idle') sim.planForVehicle(v); });
  UI.log('【调度】演示开始 → CPP 覆盖路径规划启动 (Boustrophedon S 型)', 'ai');
};
document.getElementById('btnPause').onclick = () => {
  sim.paused = !sim.paused;
  document.getElementById('btnPause').textContent = sim.paused ? '▶ 继续' : '⏸ 暂停';
  UI.log(sim.paused ? '【系统】仿真暂停' : '【系统】仿真继续', 'info');
};
document.getElementById('btnReplan').onclick = () => {
  sim.vehicles.forEach(v => sim.planForVehicle(v));
  UI.log('【AI】手动触发全局重规划 → 基于当前未清扫地图与车辆状态', 'ai');
};
document.getElementById('btnAnimal').onclick = () => sim.triggerAnimal();
document.getElementById('btnLowBat').onclick = () => sim.triggerLowBattery();
document.getElementById('btnLowWater').onclick = () => sim.triggerLowWater();
document.getElementById('btnDirty').onclick = () => sim.triggerHeavyDirty();
document.getElementById('btnOffline').onclick = () => {
  sim.setOffline(sim.online); // toggle
  UI.setNetStatus(sim.online);
};
document.getElementById('btnAddCar').onclick = () => {
  if (sim.vehicles.length < 2) { spawnVehicle(1); UI.alertBanner('2号车上线 V2V 协同', 'ok', 1800); }
};
document.getElementById('btnAddCar3').onclick = () => {
  if (sim.vehicles.length < 3) { if (sim.vehicles.length < 2) spawnVehicle(1); spawnVehicle(2); UI.alertBanner('3号车上线 多车协同', 'ok', 1800); }
};

/* ============ 6.5 参数设置面板 ============ */
const settingsModal = document.getElementById('settingsModal');

// 打开设置
document.getElementById('btnSettings').onclick = () => {
  settingsModal.classList.remove('hidden');
  // 同步当前值到滑块
  syncSettingsUI();
};

// 关闭
document.getElementById('btnCloseSettings').onclick = () => settingsModal.classList.add('hidden');

// Tab 切换
document.querySelectorAll('.stab').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.stab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.stab-content').forEach(c => c.classList.add('hidden'));
    btn.classList.add('active');
    document.getElementById('tab-' + btn.dataset.tab).classList.remove('hidden');
  };
});

// 滑块实时显示数值
document.querySelectorAll('#settingsModal input[type=range]').forEach(input => {
  input.oninput = () => {
    input.parentElement.querySelector('.sv').textContent = input.value;
  };
});

// 应用设置
document.getElementById('btnApplySettings').onclick = () => {
  readSettingsFromUI();
  buildSceneFromConfig();
  settingsModal.classList.add('hidden');
  UI.alertBanner('场景参数已更新并重建', 'ok', 2000);
};

// 恢复默认值
document.getElementById('btnResetSettings').onclick = () => {
  sceneCfg = { ...DEFAULT_CFG };
  syncSettingsUI();
};

function syncSettingsUI() {
  const map = {
    s_zones: 'zones', s_rowsPerZone: 'rowsPerZone', s_panelsPerRow: 'panelsPerRow',
    s_panelWidth: 'panelWidth', s_panelHeight: 'panelHeight', s_aisleWidth: 'aisleWidth',
    s_tiltDeg: 'tiltDeg', s_zoneGap: 'zoneGap',
    s_vehLen: 'vehLen', s_vehWid: 'vehWid', s_vehHgt: 'vehHgt', s_speed: 'speed',
    s_armRadius: 'armRadius', s_armBase: 'armBase', s_armSeg1: 'armSeg1',
    s_armSeg2: 'armSeg2', s_armSpeed: 'armSpeed',
    s_brushDia: 'brushDia', s_brushLen: 'brushLen', s_brushRPM: 'brushRPM', s_brushForce: 'brushForce'
  };
  for (const [elId, key] of Object.entries(map)) {
    const el = document.getElementById(elId);
    if (el) {
      el.value = sceneCfg[key];
      el.parentElement.querySelector('.sv').textContent = sceneCfg[key];
    }
  }
}

function readSettingsFromUI() {
  const map = {
    s_zones: 'zones', s_rowsPerZone: 'rowsPerZone', s_panelsPerRow: 'panelsPerRow',
    s_panelWidth: 'panelWidth', s_panelHeight: 'panelHeight', s_aisleWidth: 'aisleWidth',
    s_tiltDeg: 'tiltDeg', s_zoneGap: 'zoneGap',
    s_vehLen: 'vehLen', s_vehWid: 'vehWid', s_vehHgt: 'vehHgt', s_speed: 'speed',
    s_armRadius: 'armRadius', s_armBase: 'armBase', s_armSeg1: 'armSeg1',
    s_armSeg2: 'armSeg2', s_armSpeed: 'armSpeed',
    s_brushDia: 'brushDia', s_brushLen: 'brushLen', s_brushRPM: 'brushRPM', s_brushForce: 'brushForce'
  };
  for (const [elId, key] of Object.entries(map)) {
    const el = document.getElementById(elId);
    if (el) sceneCfg[key] = parseFloat(el.value);
  }
}
document.getElementById('btnReport').onclick = () => UI.showReport(sim.generateReport());
document.getElementById('closeReport').onclick = () => UI.hideReport();

document.querySelectorAll('.cam-btn').forEach(b => {
  b.onclick = () => {
    camMode = b.dataset.cam;
    UI.setCamButtonActive(camMode);
  };
});

/* ============ 7. 拾取 + 信息卡 ============ */
const ray = new THREE.Raycaster();
const mouse = new THREE.Vector2();
renderer.domElement.addEventListener('mousemove', (e) => {
  mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
  ray.setFromCamera(mouse, camera);
  // 检测面板（先检测 robot 里的标识对象）
  const targets = [];
  for (const p of farm.panels) targets.push(p.userData.panelMesh);
  for (const v of sim.vehicles) targets.push(v.group);
  const hit = ray.intersectObjects(targets, true)[0];
  if (hit) {
    let obj = hit.object;
    while (obj && !obj.userData.type) obj = obj.parent;
    if (!obj) { UI.hideInfoCard(); return; }
    if (obj.userData.type === 'panel') {
      const u = obj.userData;
      const stateText = ({ dust: '未清扫(积灰)', heavy: '重度污染', cleaning: '正在清扫', clean: '已清扫' })[u.state];
      UI.showInfoCard(`<h4>${u.panelId}</h4>
        <div>所属排<b>${u.rowId}</b></div>
        <div>所属区<b>${u.zoneId}</b></div>
        <div>状态<b>${stateText}</b></div>
        <div>规格<b>1650 × 990 mm</b></div>
        <div>倾角<b>25°</b></div>`, e.clientX, e.clientY);
    } else if (obj.userData.type === 'robot') {
      const v = sim.vehicles.find(x => x.group === obj);
      if (v) {
        UI.showInfoCard(`<h4>${v.name}</h4>
          <div>状态<b>${v.taskText}</b></div>
          <div>电量<b>${v.battery.toFixed(0)}%</b></div>
          <div>水量<b>${v.water.toFixed(0)}%</b></div>
          <div>清洁剂<b>${v.detergent.toFixed(0)}%</b></div>
          <div>负责区域<b>${v.zoneIds.join(',')}</b></div>
          <div>已清扫<b>${v.cleanedCount} 块</b></div>`, e.clientX, e.clientY);
      }
    } else {
      UI.hideInfoCard();
    }
  } else {
    UI.hideInfoCard();
  }
});

renderer.domElement.addEventListener('click', (e) => {
  ray.setFromCamera(mouse, camera);
  const robotMeshes = sim.vehicles.map(v => v.group);
  const hit = ray.intersectObjects(robotMeshes, true)[0];
  if (hit) {
    let obj = hit.object;
    while (obj && obj.userData.type !== 'robot') obj = obj.parent;
    if (obj) {
      const v = sim.vehicles.find(x => x.group === obj);
      if (v) {
        sim.vehicles.forEach(x => x.selected = false);
        v.selected = true;
        selectedVehicle = v;
      }
    }
  }
});

/* ============ 8. 通道地标 ============ */
function addAisleStrips(scene, farm) {
  const stripGroup = new THREE.Group();
  stripGroup.name = 'aisleStrips';
  const stripMat = new THREE.MeshBasicMaterial({ color: 0x3a3530, transparent: true, opacity: 0.55 });
  for (const zone of farm.zones) {
    const xs = zone.rows[0].panels.map(p => p.position.x);
    const minX = Math.min(...xs) - 1, maxX = Math.max(...xs) + 1;
    for (const row of zone.rows) {
      const geo = new THREE.PlaneGeometry(maxX - minX, 0.1);
      geo.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, stripMat);
      m.position.set((minX + maxX) / 2, 0.02, row.aisleZ);
      stripGroup.add(m);
    }
  }
  scene.add(stripGroup);
  return stripGroup;
}

/* ============ 9. 视觉同步：刷子旋转 / 信标 / 机械臂 ============ */
function syncVehicleVisuals(v, dt) {
  const j = v.group.userData.joints;

  // 信标闪烁
  const beacon = v.group.userData.beacon;
  if (beacon) {
    const blink = Math.sin(v.beaconPhase) > 0;
    beacon.material.emissiveIntensity = (v.state === 'cleaningRow' || v.paused) ? (blink ? 1.2 : 0.2) : 0.3;
  }
  // 红外热成像扇形：仅作业时高亮
  const ir = v.group.userData.irCone;
  if (ir) ir.material.opacity = v.paused && v.pausedReason === 'animal' ? 0.25 : 0.06;
  // 机械臂（自适应面板方向：臂滑到面板对侧，弯曲方向镜像）
  if (j) {
    const cleaning = v.state === 'cleaningRow';
    // 仅在清扫时显示机械臂，平时完全隐藏（避免"金属杆"观感）
    j.armRoot.visible = cleaning;
    // 判断面板在机器人 local 哪一侧
    let panelOnPosZ = false;
    if (cleaning && v.currentPanel) {
      const pl = v.currentPanel.position.clone();
      v.group.worldToLocal(pl);
      panelOnPosZ = pl.z > 0;
    }
    const flip = panelOnPosZ ? -1 : 1; // 1: 默认(-z 侧面板)  -1: 镜像(+z 侧面板)
    const tRootZ = cleaning ? 0.6 * flip : 0;
    const tArmZ  = cleaning ? 0.55 * flip : 0.55;  // armRoot 滑到面板对侧
    const tSeg1  = cleaning ? 0.15 * flip : 0;
    const tSeg2  = cleaning ? 0.2 * flip : 0;
    const tSeg3  = cleaning ? 0.1 * flip : 0;
    const ease = 1 - Math.exp(-3 * dt);
    j.armRoot.rotation.z = THREE.MathUtils.lerp(j.armRoot.rotation.z, tRootZ, ease);
    j.armRoot.position.z = THREE.MathUtils.lerp(j.armRoot.position.z, tArmZ, ease);
    j.seg1.rotation.x = THREE.MathUtils.lerp(j.seg1.rotation.x, tSeg1, ease);
    j.seg2.rotation.x = THREE.MathUtils.lerp(j.seg2.rotation.x, tSeg2, ease);
    j.seg3.rotation.x = THREE.MathUtils.lerp(j.seg3.rotation.x, tSeg3, ease);
    // 微小摆动模拟扫掠
    if (cleaning) {
      v.armSwing += dt * 2.5;
      j.brushHolder.position.x = Math.sin(v.armSwing) * 0.35;
    } else {
      j.brushHolder.position.x = THREE.MathUtils.lerp(j.brushHolder.position.x, 0, 1 - Math.exp(-3 * dt));
    }
    // 刷子旋转
    if (cleaning) j.brush.rotation.x += dt * 18;
    // 喷水雾
    j.spray.material.opacity = cleaning ? 0.35 + Math.sin(v.armSwing * 2) * 0.15 : THREE.MathUtils.lerp(j.spray.material.opacity, 0, 1 - Math.exp(-3 * dt));
    j.spray.scale.setScalar(cleaning ? 1 + Math.sin(v.armSwing * 3) * 0.2 : 1);
  }
}

/* ============ 10. 相机模式 ============ */
function updateCamera(dt) {
  if (camMode === 'overview') {
    controls.enabled = true;
    return;
  }
  controls.enabled = false;
  const v = selectedVehicle || sim.vehicles[0];
  if (!v) return;
  if (camMode === 'follow') {
    const off = new THREE.Vector3(-8, 6, 8);
    const target = v.group.position.clone().add(off);
    camera.position.lerp(target, 1 - Math.exp(-3 * dt));
    controls.target.lerp(v.group.position.clone().add(new THREE.Vector3(0, 1.2, 0)), 1 - Math.exp(-4 * dt));
  } else if (camMode === 'fpv') {
    const yaw = v.group.rotation.y;
    const fwd = new THREE.Vector3(Math.cos(yaw) * 1.4, 1.7, -Math.sin(yaw) * 1.4);
    camera.position.lerp(v.group.position.clone().add(fwd), 1 - Math.exp(-6 * dt));
    const look = v.group.position.clone().add(new THREE.Vector3(Math.cos(yaw) * 8, 1.2, -Math.sin(yaw) * 8));
    controls.target.lerp(look, 1 - Math.exp(-6 * dt));
  }
  camera.lookAt(controls.target);
}

/* ============ 11. 主循环 ============ */
let last = performance.now();
let uiTickAccum = 0;
function animate(now) {
  const dt = Math.min((now - last) / 1000, 0.08);
  last = now;

  // 仿真步进
  sim.tick(dt);

  // 刷新主路径每隔 0.4s（避免太频繁重建）
  uiTickAccum += dt;

  // 视觉同步
  for (const v of sim.vehicles) syncVehicleVisuals(v, dt);

  // 活物视觉脉冲
  if (creature.visible) {
    const r = creature.userData.ring;
    r.material.opacity = 0.35 + Math.sin(now * 0.008) * 0.15;
    r.scale.setScalar(1 + Math.sin(now * 0.006) * 0.15);
  }

  // 相机
  updateCamera(dt);
  controls.update();

  // UI 0.2s 刷新一次
  if (uiTickAccum > 0.2) {
    uiTickAccum = 0;
    UI.updateVehicleCards(sim.vehicles, (v) => {
      sim.vehicles.forEach(x => x.selected = false);
      v.selected = true;
      selectedVehicle = v;
    });
    UI.updateKPIs(sim);
    // 主路径刷新（车辆位置变化时）
    for (const v of sim.vehicles) {
      if (v.state === 'idle' || v.state === 'toAisle') sim.refreshMainPath(v);
    }
  }

  renderer.render(scene, camera);
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

/* ============ 12. 自适应 ============ */
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// 初始覆盖率刷新
UI.updateVehicleCards(sim.vehicles, (v) => { selectedVehicle = v; });
UI.updateKPIs(sim);
UI.setNetStatus(true);

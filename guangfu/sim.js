// sim.js — 仿真状态机：路径规划、车辆调度、事件、多车协同
import * as THREE from 'three';
import { applyPanelState } from './world.js';

export const VEHICLE_COLORS = [0xff8a3d, 0x2dd4bf, 0xa78bfa, 0xfbbf24];

/** 单台车辆状态机
 *  states: idle | toAisle | cleaningRow | toSupply | atSupply | returnToBreakpoint | paused | offline
 */
export class Vehicle {
  constructor(id, name, color, scene3D, robotGroup) {
    this.id = id;
    this.name = name;
    this.color = color;
    this.group = robotGroup; // THREE.Group
    this.scene3D = scene3D;

    this.state = 'idle';
    this.battery = 100;
    this.water = 100;
    this.detergent = 100;
    this.speed = 4.5; // m/s

    // 任务
    this.zoneIds = []; // 该车负责的 zone 列表
    this.queue = []; // 待清扫面板列表（按规划顺序）
    this.currentPanel = null;
    this.breakpoint = null; // 补给前的断点
    this.targetPos = null; // 当前导航目标
    this.cleanProgress = 0; // 当前面板清扫进度 0-1
    this.dwellTime = 0;

    // 视觉
    this.brushSpin = 0;
    this.beaconPhase = 0;
    this.armSwing = 0;
    this.targetArmYaw = 0;
    this.targetArmPitch = 0;

    // 协同
    this.paused = false;
    this.pausedReason = '';
    this.online = true;

    // 导航运路点（避让面板区域）
    this.waypoints = [];
    this.wpIndex = 0;

    // 历史轨迹
    this.trail = [];
    this.lastTrailPos = new THREE.Vector3();

    // 统计
    this.cleanedCount = 0;
    this.supplyCount = 0;

    // 当前任务文本
    this.taskText = '待机';
  }

  get position() { return this.group.position; }

  setOnline(online) {
    this.online = online;
  }

  /** 该车每帧消耗 */
  consume(dt, isCleaning) {
    if (this.state === 'paused' || this.state === 'idle') return;
    if (isCleaning) {
      this.battery -= 0.55 * dt;
      this.water -= 1.1 * dt;
      this.detergent -= 0.4 * dt;
    } else {
      this.battery -= 0.18 * dt;
    }
    this.battery = Math.max(0, this.battery);
    this.water = Math.max(0, this.water);
    this.detergent = Math.max(0, this.detergent);
  }
}

/** 仿真主控 */
export class Simulation {
  constructor(scene3D, world, options) {
    this.scene3D = scene3D;
    this.world = world; // { panels, rows, zones, group }
    this.stations = options.stations;
    this.creature = options.creature; // creature group (隐藏在角落)
    this.creature.visible = false;

    this.vehicles = [];
    this.paused = false;
    this.online = true; // 整体网络
    this.aiMode = 'cloud'; // cloud | edge
    this.eventCount = 0;

    // 路径可视化对象（每车一组）
    this.pathLines = new Map(); // vehId -> { mainLine, supplyLine, trailLine, breakpointMarker }

    // 时间
    this.elapsed = 0;
    this.envWind = 3.2;
    this.envIrr = 820;
    this.envTemp = 28;
    this.envPanel = 42;

    // 监听
    this.onEvent = () => {};
    this.onLog = () => {};
  }

  log(msg, type = 'info') {
    this.onLog(msg, type);
  }

  /** 区域分配：将 zones 平均分给所有车辆 */
  rebalanceZones() {
    const zoneIds = this.world.zones.map(z => z.id);
    const n = this.vehicles.length;
    if (n === 0) return;
    this.vehicles.forEach(v => v.zoneIds = []);
    zoneIds.forEach((zid, i) => {
      this.vehicles[i % n].zoneIds.push(zid);
    });
    this.log(`【调度】区域分配: ${this.vehicles.map(v => `${v.name}→${v.zoneIds.join(',')}`).join(' | ')}`, 'ai');
  }

  addVehicle(v) {
    this.vehicles.push(v);
    this.rebalanceZones();
    // 重新分配任务
    this.vehicles.forEach(veh => this.planForVehicle(veh));
    this.ensurePathObjects(v);
    this.log(`【V2V】${v.name} 已上线，加入协同网络`, 'ok');
  }

  ensurePathObjects(v) {
    if (this.pathLines.has(v.id)) return;
    const mainMat = new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.85 });
    const supplyMat = new THREE.LineDashedMaterial({ color: 0x3b82f6, dashSize: 0.6, gapSize: 0.4, transparent: true, opacity: 0.9 });
    const trailMat = new THREE.LineBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.7 });

    const mainLine = new THREE.Line(new THREE.BufferGeometry(), mainMat);
    const supplyLine = new THREE.Line(new THREE.BufferGeometry(), supplyMat);
    const trailLine = new THREE.Line(new THREE.BufferGeometry(), trailMat);

    mainLine.frustumCulled = false;
    supplyLine.frustumCulled = false;
    trailLine.frustumCulled = false;
    this.scene3D.add(mainLine);
    this.scene3D.add(supplyLine);
    this.scene3D.add(trailLine);

    // 断点标记
    const bpGeo = new THREE.RingGeometry(0.4, 0.7, 24);
    bpGeo.rotateX(-Math.PI / 2);
    const bpMat = new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.9, side: THREE.DoubleSide });
    const bpMarker = new THREE.Mesh(bpGeo, bpMat);
    bpMarker.position.y = 0.05;
    bpMarker.visible = false;
    this.scene3D.add(bpMarker);

    this.pathLines.set(v.id, { mainLine, supplyLine, trailLine, bpMarker });
  }

  /** 为车辆生成 S 型覆盖路径队列 */
  planForVehicle(v) {
    const allRows = this.world.rows.filter(r => v.zoneIds.includes(r.zoneId));
    const queue = [];
    let dir = 1;
    for (let r = 0; r < allRows.length; r++) {
      const row = allRows[r];
      const panels = row.panels.filter(p => p.userData.state !== 'clean');
      const ordered = dir > 0 ? panels.slice() : panels.slice().reverse();
      // 重污染优先：可以将 heavy 提到该行队首
      ordered.sort((a, b) => {
        const sa = a.userData.state === 'heavy' ? 0 : 1;
        const sb = b.userData.state === 'heavy' ? 0 : 1;
        return sa - sb;
      });
      for (const p of ordered) queue.push(p);
      dir = -dir;
    }
    v.queue = queue;
    if (v.state === 'idle') {
      v.state = 'idle';
      v.taskText = `准备清扫 ${v.zoneIds.join(',')} 区 ${v.queue.length} 块板`;
    }
    this.refreshMainPath(v);
  }

  /** 更新主路径线条（含绕行路径） */
  refreshMainPath(v) {
    const obj = this.pathLines.get(v.id);
    if (!obj) return;

    const pts = [v.position.clone().setY(0.08)];
    const curNearestZ = this.findNearestAisleZ(v.position.z);
    let prevAisleZ = Math.abs(v.position.z - curNearestZ) < 1.5 ? curNearestZ : v.position.z;
    let prevInAisle = Math.abs(v.position.z - curNearestZ) < 1.5;
    let prevX = v.position.x;

    for (let i = 0; i < v.queue.length; i++) {
      const panel = v.queue[i];
      const targetAisleZ = panel.userData.aislePos.z;
      // 行间切换时插入绕行航路点
      if (!prevInAisle || Math.abs(prevAisleZ - targetAisleZ) > 0.5) {
        const bypassX = this.getBypassX(prevX, prevAisleZ, targetAisleZ);
        pts.push(new THREE.Vector3(bypassX, 0.08, prevAisleZ));
        pts.push(new THREE.Vector3(bypassX, 0.08, targetAisleZ));
      }
      pts.push(panel.userData.aislePos.clone().setY(0.08));
      prevAisleZ = targetAisleZ;
      prevInAisle = true;
      prevX = panel.position.x;
    }
    obj.mainLine.geometry.dispose();
    obj.mainLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
  }

  refreshSupplyPath(v, clear) {
    const obj = this.pathLines.get(v.id);
    if (!obj) return;
    if (clear || !v.waypoints || v.waypoints.length === 0) {
      obj.supplyLine.geometry.dispose();
      obj.supplyLine.geometry = new THREE.BufferGeometry();
      return;
    }
    const pts = v.waypoints.map(wp => wp.clone().setY(0.1));
    obj.supplyLine.geometry.dispose();
    obj.supplyLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    obj.supplyLine.computeLineDistances();
  }

  appendTrail(v) {
    const obj = this.pathLines.get(v.id);
    if (!obj) return;
    const dist = v.position.distanceTo(v.lastTrailPos);
    if (dist > 0.5 || v.trail.length === 0) {
      v.trail.push(v.position.clone().setY(0.05));
      v.lastTrailPos.copy(v.position);
      if (v.trail.length > 1500) v.trail.shift();
      obj.trailLine.geometry.dispose();
      obj.trailLine.geometry = new THREE.BufferGeometry().setFromPoints(v.trail);
    }
  }

  /** 切换 AI 模式 */
  setOffline(off) {
    this.online = !off;
    this.aiMode = off ? 'edge' : 'cloud';
    this.vehicles.forEach(v => v.setOnline(!off));
    if (off) this.log('【网络】云端断连 → 切换至车端离线小模型 (OpenClaw 蒸馏)', 'warn');
    else this.log('【网络】云端恢复 → 大模型(豆包)接管调度，数据回传同步', 'ai');
    this.onEvent({ type: 'aiMode', mode: this.aiMode });
  }

  /** 触发活物事件：在最前一台正在作业的车前方放置 creature */
  triggerAnimal() {
    const v = this.vehicles.find(x => x.state === 'cleaningRow' || x.state === 'toAisle') || this.vehicles[0];
    if (!v) return;
    const fwd = new THREE.Vector3(Math.cos(v.group.rotation.y), 0, -Math.sin(v.group.rotation.y));
    // 取 v.position + 朝当前目标方向 6m
    let dir;
    if (v.targetPos) dir = v.targetPos.clone().sub(v.position).setY(0).normalize();
    else dir = fwd;
    const pos = v.position.clone().add(dir.multiplyScalar(7));
    this.creature.position.copy(pos);
    this.creature.visible = true;
    this.creature.userData.appearedAt = this.elapsed;
    this.creature.userData.duration = 7 + Math.random() * 4;
    this.creature.userData.startPos = pos.clone();

    v.paused = true;
    v.pausedReason = 'animal';
    if (v.state === 'cleaningRow') {
      v.breakpoint = { panel: v.currentPanel, returnPos: v.position.clone() };
      this.markBreakpoint(v, v.position);
    }
    this.eventCount++;
    this.log(`【红外】${v.name} 检测到活物热源 → 立即停车 / 机械臂停止 / 声光驱赶`, 'danger');
    this.log(`【AI】${this.aiMode === 'cloud' ? '云端豆包' : '车端小模型'}: 等待活物离开后恢复原路径`, 'ai');
    this.onEvent({ type: 'alert', text: '⚠ 活物入侵！机器人安全暂停', level: 'danger' });
  }

  /** 触发低电量 */
  triggerLowBattery() {
    const v = this.vehicles[0];
    if (!v) return;
    v.battery = Math.min(v.battery, 18);
    this.eventCount++;
    this.log(`【告警】${v.name} 电量降至 ${v.battery.toFixed(0)}% → 启动安全返航`, 'warn');
  }

  triggerLowWater() {
    const v = this.vehicles[0];
    if (!v) return;
    v.water = Math.min(v.water, 12);
    this.eventCount++;
    this.log(`【告警】${v.name} 水量降至 ${v.water.toFixed(0)}% → 前往补水站`, 'warn');
  }

  /** 触发某区域重污 */
  triggerHeavyDirty() {
    const candidates = this.world.panels.filter(p => p.userData.state === 'dust');
    if (candidates.length === 0) return;
    const cx = (Math.random() - 0.5) * 30;
    const cz = (Math.random() - 0.5) * 30;
    let n = 0;
    for (const p of candidates) {
      if (p.position.distanceTo(new THREE.Vector3(cx, 0, cz)) < 5 && Math.random() < 0.7) {
        p.userData.state = 'heavy';
        n++;
      }
    }
    // 重新规划队列（重污染优先）
    this.vehicles.forEach(v => {
      // 保留正在清扫的当前面板
      const cur = v.currentPanel;
      this.planForVehicle(v);
      if (cur && cur.userData.state !== 'clean') v.queue.unshift(cur);
    });
    this.eventCount++;
    this.log(`【视觉】检测到 ${n} 块重污染光伏板 → 路径已动态重规划，优先驻扫`, 'warn');
    this.log(`【AI】${this.aiMode === 'cloud' ? '云端' : '车端'}插入优先任务: D* Lite 局部重规划`, 'ai');
  }

  /** V2V 协同：当某车补给时，已完成本区任务的空闲车支援 */
  v2vAssist() {
    const idle = this.vehicles.find(v => v.queue.length === 0 && v.state === 'idle');
    const busy = this.vehicles.find(v =>
      (v.state === 'toSupply' || v.state === 'atSupply' || v.state === 'returnToBreakpoint') && v.queue.length > 6
    );
    if (idle && busy) {
      // 把 busy 队列后半段交给 idle
      const handover = busy.queue.splice(Math.floor(busy.queue.length / 2));
      idle.queue.push(...handover);
      idle.taskText = `支援 ${busy.name} (${handover.length} 块板)`;
      idle.state = 'idle';
      this.refreshMainPath(idle);
      this.refreshMainPath(busy);
      this.log(`【V2V】${idle.name} 接管 ${busy.name} 的 ${handover.length} 块板任务`, 'ok');
      this.log(`【AI】调度建议: 区域任务再分配 (能源约束 VRP)`, 'ai');
    }
  }

  markBreakpoint(v, pos) {
    const obj = this.pathLines.get(v.id);
    if (!obj) return;
    obj.bpMarker.position.set(pos.x, 0.05, pos.z);
    obj.bpMarker.visible = true;
  }

  hideBreakpoint(v) {
    const obj = this.pathLines.get(v.id);
    if (!obj) return;
    obj.bpMarker.visible = false;
  }

  /* ============ 航路点导航：避让光伏板区域 ============ */

  /** 缓存光伏场站边界 */
  getFarmBounds() {
    if (this._farmBounds) return this._farmBounds;
    let minX = Infinity, maxX = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (const p of this.world.panels) {
      minX = Math.min(minX, p.position.x);
      maxX = Math.max(maxX, p.position.x);
      minZ = Math.min(minZ, p.position.z);
      maxZ = Math.max(maxZ, p.position.z);
    }
    this._farmBounds = { minX: minX - 1, maxX: maxX + 1, minZ: minZ - 2, maxZ: maxZ + 2 };
    return this._farmBounds;
  }

  /** 获取所有通道 z 坐标（去重排序） */
  getAisleZList() {
    if (this._aisleZList) return this._aisleZList;
    this._aisleZList = [...new Set(this.world.rows.map(r => r.aisleZ))].sort((a, b) => a - b);
    return this._aisleZList;
  }

  /** 获取各区 X 边界（用于相邻行捷径绕行） */
  getZoneBounds() {
    if (this._zoneBounds) return this._zoneBounds;
    const zoneMap = {};
    for (const row of this.world.rows) {
      const zid = row.zoneId;
      if (!zoneMap[zid]) zoneMap[zid] = { minX: Infinity, maxX: -Infinity };
      for (const p of row.panels) {
        zoneMap[zid].minX = Math.min(zoneMap[zid].minX, p.position.x);
        zoneMap[zid].maxX = Math.max(zoneMap[zid].maxX, p.position.x);
      }
    }
    this._zoneBounds = zoneMap;
    return zoneMap;
  }

  /** 计算绕行 X 坐标：相邻行用区边缘捷径，远距离用场站高速路 */
  getBypassX(curX, curAisleZ, targetAisleZ, targetPos = null) {
    const bounds = this.getFarmBounds();
    const leftHW = bounds.minX - 2.5;
    const rightHW = bounds.maxX + 2.5;
    const midX = (bounds.minX + bounds.maxX) / 2;

    // 目标在右侧场外（如补给站）或当前在场外右侧 → 走右高速路
    if (targetPos && targetPos.x > bounds.maxX) return rightHW;
    if (curX > bounds.maxX) return rightHW;

    // 判断是否相邻行（间距 ≤ 1.5 倍行步长）
    const aisleList = this.getAisleZList();
    const aisleStep = aisleList.length > 1 ? aisleList[1] - aisleList[0] : 3.3;
    const isAdjacent = Math.abs(curAisleZ - targetAisleZ) <= aisleStep * 1.5;

    if (isAdjacent) {
      // 相邻行 → 用区边缘捷径（只需走到最近一排面板外侧即可换行）
      const zoneBounds = this.getZoneBounds();
      let nearestZone = null, nearestDist = Infinity;
      for (const zb of Object.values(zoneBounds)) {
        const mid = (zb.minX + zb.maxX) / 2;
        const d = Math.abs(curX - mid);
        if (d < nearestDist) { nearestDist = d; nearestZone = zb; }
      }
      if (nearestZone) {
        const leftEdge = nearestZone.minX - 1.5;
        const rightEdge = nearestZone.maxX + 1.5;
        return curX < (nearestZone.minX + nearestZone.maxX) / 2 ? leftEdge : rightEdge;
      }
    }

    // 远距离 → 场站高速路
    return curX < midX ? leftHW : rightHW;
  }

  /** 找最近的通道 z */
  findNearestAisleZ(z) {
    const list = this.getAisleZList();
    let best = list[0], bestDist = Math.abs(z - list[0]);
    for (const az of list) {
      const d = Math.abs(z - az);
      if (d < bestDist) { bestDist = d; best = az; }
    }
    return best;
  }

  /** 生成避障航路点：只在通道和绕行点行驶 */
  generateWaypoints(v, targetPos) {
    const waypoints = [];
    const curPos = v.position.clone();
    const curAisleZ = this.findNearestAisleZ(curPos.z);
    const targetAisleZ = this.findNearestAisleZ(targetPos.z);

    // 同一通道 → 直走
    if (Math.abs(curAisleZ - targetAisleZ) < 0.5) {
      waypoints.push(targetPos.clone());
      return waypoints;
    }

    // 不同通道 → 绕行
    const startZ = Math.abs(curPos.z - curAisleZ) < 1.5 ? curAisleZ : curPos.z;
    const bypassX = this.getBypassX(curPos.x, startZ, targetAisleZ, targetPos);

    waypoints.push(new THREE.Vector3(bypassX, 0, startZ));
    waypoints.push(new THREE.Vector3(bypassX, 0, targetAisleZ));
    waypoints.push(targetPos.clone());

    return waypoints;
  }

  /** 沿航路点逐段导航，到达最终目标返回 true */
  navigateWaypoints(v, dt) {
    if (!v.waypoints || v.waypoints.length === 0 || v.wpIndex >= v.waypoints.length) return true;
    const target = v.waypoints[v.wpIndex];
    const arrived = this.moveTowards(v, target, dt);
    if (arrived) {
      v.wpIndex++;
      return v.wpIndex >= v.waypoints.length;
    }
    return false;
  }

  /** 检查是否需要补给 */
  needSupply(v) {
    if (v.battery < 20) return 'charge';
    if (v.water < 15) return 'water';
    if (v.detergent < 12) return 'detergent';
    return null;
  }

  /** 主仿真步进 */
  tick(dt) {
    if (this.paused) return;
    this.elapsed += dt;

    // 环境数据漂移
    this.envWind += (Math.random() - 0.5) * 0.05;
    this.envWind = Math.max(0.5, Math.min(8, this.envWind));
    this.envIrr += (Math.random() - 0.5) * 4;
    this.envIrr = Math.max(400, Math.min(1100, this.envIrr));
    this.envTemp += (Math.random() - 0.5) * 0.05;
    this.envPanel = this.envTemp + 14 + (this.envIrr - 800) * 0.01;

    // 活物消失
    if (this.creature.visible) {
      const t = this.elapsed - this.creature.userData.appearedAt;
      // 活物缓慢移动
      this.creature.position.x += Math.sin(this.elapsed * 0.8) * 0.02;
      this.creature.position.z += 0.03;
      if (t > this.creature.userData.duration) {
        this.creature.visible = false;
        this.log('【红外】活物离开 → 安全确认中（3s）', 'info');
        // 恢复所有因活物暂停的车辆
        setTimeout(() => {
          for (const v of this.vehicles) {
            if (v.paused && v.pausedReason === 'animal') {
              v.paused = false;
              v.pausedReason = '';
              this.log(`【恢复】${v.name} 安全确认完毕，继续原路径`, 'ok');
              this.hideBreakpoint(v);
            }
          }
        }, 1200);
      }
    }

    // V2V 周期性检查
    if (Math.floor(this.elapsed) % 5 === 0 && Math.floor(this.elapsed * 10) % 50 === 0) {
      this.v2vAssist();
    }

    for (const v of this.vehicles) this.tickVehicle(v, dt);
  }

  tickVehicle(v, dt) {
    if (v.paused) return;

    // 信标闪烁
    v.beaconPhase += dt * 3;

    // 检查补给需求（只在执行作业的状态下触发）
    if ((v.state === 'idle' || v.state === 'toAisle' || v.state === 'cleaningRow') && this.needSupply(v)) {
      const reason = this.needSupply(v);
      // 记录断点
      v.breakpoint = {
        panel: v.currentPanel || v.queue[0] || null,
        returnPos: v.position.clone()
      };
      if (v.breakpoint.panel) v.queue.unshift(v.breakpoint.panel); // 把当前/下一块退回队首
      v.currentPanel = null;
      v.cleanProgress = 0;
      v.state = 'toSupply';
      const station = this.stations[reason];
      v.targetPos = station.userData.dockPos.clone();
      v.waypoints = this.generateWaypoints(v, v.targetPos);
      v.wpIndex = 0;
      v.supplyType = reason;
      v.taskText = `前往${station.userData.label}补给`;
      this.markBreakpoint(v, v.breakpoint.returnPos);
      this.refreshSupplyPath(v);
      this.log(`【补给】${v.name} ${reason==='charge'?'电量':reason==='water'?'水量':'清洁剂'}低 → 记录断点 → ${station.userData.label}`, 'warn');
      v.supplyCount++;
      return;
    }

    switch (v.state) {
      case 'idle':
        if (v.queue.length > 0) {
          v.currentPanel = v.queue.shift();
          v.targetPos = v.currentPanel.userData.aislePos.clone();
          v.waypoints = this.generateWaypoints(v, v.targetPos);
          v.wpIndex = 0;
          v.state = 'toAisle';
          v.taskText = `前往 ${v.currentPanel.userData.panelId}`;
          this.refreshMainPath(v);
        } else {
          v.taskText = '本区已完成 · 待机/支援';
        }
        break;

      case 'toAisle': {
        const arrived = this.navigateWaypoints(v, dt);
        v.consume(dt, false);
        if (arrived) {
          v.state = 'cleaningRow';
          v.cleanProgress = 0;
          v.dwellTime = 0;
          v.currentPanel.userData.state = 'cleaning';
          applyPanelState(v.currentPanel);
          v.taskText = `清扫 ${v.currentPanel.userData.panelId}`;
          // 朝向板（使机械臂 local-z 侧朝面板：arm 装在 +z，弯向 -z）
          const dir = v.currentPanel.position.clone().sub(v.position).setY(0).normalize();
          v.targetYaw = Math.atan2(-dir.x, -dir.z);
        }
        break;
      }

      case 'cleaningRow': {
        // 机械臂摆出 + 喷水 + 刷子转
        v.targetArmYaw = -Math.PI / 2; // 摆向板（侧面）
        v.targetArmPitch = -0.5; // 微下压贴板面
        const speedFactor = v.currentPanel.userData.state === 'heavy' ? 0.45 : 1.0;
        v.cleanProgress += dt * 0.4 * speedFactor;
        v.dwellTime += dt;
        v.consume(dt, true);
        if (v.cleanProgress >= 1) {
          v.currentPanel.userData.state = 'clean';
          applyPanelState(v.currentPanel);
          v.cleanedCount++;
          this.log(`【清扫】${v.name} 完成 ${v.currentPanel.userData.panelId} (${v.dwellTime.toFixed(1)}s)`, 'ok');
          v.currentPanel = null;
          v.state = 'idle';
          v.targetArmYaw = 0;
          v.targetArmPitch = 0;
          this.refreshMainPath(v);
        }
        break;
      }

      case 'toSupply': {
        const arrived = this.navigateWaypoints(v, dt);
        v.consume(dt, false);
        if (arrived) {
          v.state = 'atSupply';
          v.dwellTime = 0;
          v.taskText = `补给中 (${v.supplyType})`;
          this.log(`【补给】${v.name} 已对接 ${this.stations[v.supplyType].userData.label} (AprilTag 视觉对位)`, 'ok');
        }
        break;
      }

      case 'atSupply': {
        v.dwellTime += dt;
        // 充能
        if (v.supplyType === 'charge') v.battery = Math.min(100, v.battery + 22 * dt);
        else if (v.supplyType === 'water') v.water = Math.min(100, v.water + 30 * dt);
        else if (v.supplyType === 'detergent') v.detergent = Math.min(100, v.detergent + 30 * dt);
        // 同时缓慢补其他
        v.battery = Math.min(100, v.battery + 4 * dt);
        v.water = Math.min(100, v.water + 4 * dt);
        v.detergent = Math.min(100, v.detergent + 4 * dt);

        if (v.battery > 95 && v.water > 90 && v.detergent > 90) {
          v.state = 'returnToBreakpoint';
          v.targetPos = v.breakpoint ? v.breakpoint.returnPos.clone() : v.position.clone();
          v.waypoints = this.generateWaypoints(v, v.targetPos);
          v.wpIndex = 0;
          v.taskText = '返回断点';
          this.refreshSupplyPath(v);
          this.log(`【补给】${v.name} 补给完成 → 返回断点继续作业`, 'ok');
        }
        break;
      }

      case 'returnToBreakpoint': {
        const arrived = this.navigateWaypoints(v, dt);
        v.consume(dt, false);
        if (arrived) {
          this.refreshSupplyPath(v, true);
          this.hideBreakpoint(v);
          v.breakpoint = null;
          v.state = 'idle';
          v.taskText = '已回到断点 → 继续清扫';
        }
        break;
      }
    }
  }

  /** 朝目标点导航。返回是否到达 */
  moveTowards(v, target, dt) {
    const cur = v.position;
    const dx = target.x - cur.x;
    const dz = target.z - cur.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist < 0.15) return true;

    // 期望 yaw（atan2 z, x，但 three.js 中 group.rotation.y 是绕 y 轴）
    const targetYaw = Math.atan2(-dz, dx);
    // 平滑转向
    let yawDelta = targetYaw - v.group.rotation.y;
    while (yawDelta > Math.PI) yawDelta -= 2 * Math.PI;
    while (yawDelta < -Math.PI) yawDelta += 2 * Math.PI;
    const turnSpeed = 2.5;
    if (Math.abs(yawDelta) > 0.05) {
      v.group.rotation.y += Math.sign(yawDelta) * Math.min(Math.abs(yawDelta), turnSpeed * dt);
      // 转向中减速
      const moveSpeed = v.speed * 0.3;
      const step = Math.min(moveSpeed * dt, dist);
      cur.x += (dx / dist) * step;
      cur.z += (dz / dist) * step;
    } else {
      const step = Math.min(v.speed * dt, dist);
      cur.x += (dx / dist) * step;
      cur.z += (dz / dist) * step;
    }
    this.appendTrail(v);
    return false;
  }

  /** 总进度 */
  getCoverage() {
    const total = this.world.panels.length;
    const done = this.world.panels.filter(p => p.userData.state === 'clean').length;
    return { total, done, ratio: total ? done / total : 0 };
  }

  generateReport() {
    const cov = this.getCoverage();
    const heavy = this.world.panels.filter(p => p.userData.state === 'heavy').length;
    const remaining = this.world.panels.filter(p => p.userData.state !== 'clean').length;
    const totalSupply = this.vehicles.reduce((s, v) => s + v.supplyCount, 0);
    const totalCleaned = this.vehicles.reduce((s, v) => s + v.cleanedCount, 0);
    const area = totalCleaned * 1.65 * 0.99; // 单板面积
    const earnings = (area * 0.18 * 4.5 * 0.6).toFixed(2); // 假设每㎡日发电 + 收益估算
    return {
      duration: this.elapsed.toFixed(1),
      coverage: (cov.ratio * 100).toFixed(1),
      cleaned: cov.done,
      total: cov.total,
      remaining,
      heavy,
      supply: totalSupply,
      alerts: this.eventCount,
      vehicles: this.vehicles.map(v => ({
        name: v.name,
        cleaned: v.cleanedCount,
        supply: v.supplyCount,
        bat: v.battery.toFixed(0),
        water: v.water.toFixed(0),
        detergent: v.detergent.toFixed(0)
      })),
      area: area.toFixed(1),
      earnings,
      aiMode: this.aiMode === 'cloud' ? '云端大模型(豆包)' : '车端离线小模型(OpenClaw)'
    };
  }
}

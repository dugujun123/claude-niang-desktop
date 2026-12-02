'use strict';
// 页面能用的接口只有这些，页面本身拿不到 Node。
const { contextBridge, ipcRenderer } = require('electron');

const on = ch => fn => ipcRenderer.on(ch, (e, m) => fn(m));

contextBridge.exposeInMainWorld('niang', {
  // 本体
  ignore: v => ipcRenderer.send('pet:ignore', !!v),
  click: () => ipcRenderer.send('pet:click'),
  wheel: dy => ipcRenderer.send('pet:wheel', Number(dy) || 0),
  dragStart: m => ipcRenderer.send('pet:drag-start', m),
  dragMove: m => ipcRenderer.send('pet:drag-move', m),
  dragEnd: m => ipcRenderer.send('pet:drag-end', m),
  onBody: on('pet:body'),
  onAnim: on('pet:anim'),
  onSound: on('pet:sound'),
  onTilt: on('pet:tilt'),
  onDragging: on('pet:dragging'),
  onAct: on('pet:act'),     // 自己玩的小动作：一串 [帧, 毫秒]，播完回到当前状态
  onHeld: on('pet:held'),   // 被拎起来或在空中（true），落地（false）
  onFace: on('pet:face'),   // 悬空时朝哪边：1 朝右（原图），-1 朝左（镜像）
  // 状态签
  statusSize: s => ipcRenderer.send('status:size', s),
  onStatusShow: on('status:show'),
  onStatusHide: on('status:hide'),
  // 气泡
  bubbleSize: s => ipcRenderer.send('bubble:size', s),
  bubbleHidden: () => ipcRenderer.send('bubble:hidden'),
  onBubbleShow: on('bubble:show'),
  onBubblePlace: on('bubble:place'),
  onBubbleHide: on('bubble:hide')
});

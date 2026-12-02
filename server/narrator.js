// 规则降级时的模板叙事（DOC-05 5.4）。降级必须可见，因此统一加前缀标记。
const KIND_LABEL = {
  speak: '开口',
  use: '动手',
  attack: '出手',
  observe: '观察',
  custom: '行动',
};

function short(text, max = 80) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function templateNarration(actions, state) {
  const lines = actions.map((action) => {
    const actor = state.entities[action.actorId];
    const name = actor?.name ?? '某人';
    const targetNames = (action.targets ?? [])
      .map((target) => state.entities[target.entityId]?.name)
      .filter(Boolean);
    const targetText = targetNames.length ? `对${targetNames.join('、')}` : '';
    // 移动（TASK-03）：降级时也必须输出 [位置] 标记，前端据此更新地图当前区域
    if (action.kind === 'move') {
      const move = action._move;
      return `${name} 前往${move?.toName ?? short(action.intent, 24)}。[位置]${move?.toId ?? ''}`;
    }
    if (action.kind === 'speak') return `${name} 开口：「${short(action.intent)}」`;
    if (action.kind === 'observe') return `${name} 环顾四周，留意${targetText || '周围'}的动静。`;
    if (action.kind === 'attack') return `${name} ${targetText}出手：${short(action.intent, 60)}`;
    return `${name} ${targetText}${KIND_LABEL[action.kind] ?? '行动'}：${short(action.intent)}`;
  });
  return lines.length ? `【规则裁决】${lines.join(' ')}` : '【规则裁决】本回合没有产生可见变化。';
}

// token 估算（L0）：中英混排的粗估，只用于预算裁剪，不追求精确。
export function estimateTokens(text) {
  const s = String(text ?? '');
  let cjk = 0;
  for (const ch of s) {
    if (/[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch)) cjk += 1;
  }
  const rest = s.length - cjk;
  return Math.ceil(cjk * 1.05 + rest / 3.6);
}

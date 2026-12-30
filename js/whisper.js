// Whisper itself, as two ONNX models: one listens to 30 seconds of audio, the other writes tokens one at a time.
/** ort: ONNX Runtime. listener, writer: its sessions. follow: the attention heads that keep time with the audio, [layer, head]. */
export function whisper(ort, listener, writer, { layers, heads, size, follow }) {
  let heard = null, kept = {};
  const names = Array.from({ length: layers }, (_, l) => ['decoder.key', 'decoder.value', 'encoder.key', 'encoder.value'].map((k) => `${l}.${k}`)).flat();
  const looking = Array.from({ length: layers }, (_, l) => `cross_attentions.${l}`);

  async function run(tokens, first, wanted) {
    const input = {
      input_ids: new ort.Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]),
      encoder_hidden_states: heard, use_cache_branch: new ort.Tensor('bool', [!first], [1]),
    };
    for (const n of names) input[`past_key_values.${n}`] = first ? new ort.Tensor('float32', new Float32Array(0), [1, heads, 0, size]) : kept[n];
    return writer.run(input, wanted);
  }
  async function step(tokens, first) {
    const out = await run(tokens, first, ['logits', ...names.filter((n) => first || n.includes('decoder')).map((n) => `present.${n}`)]);
    for (const n of names) if (out[`present.${n}`]) kept[n] = out[`present.${n}`];
    const { data, dims } = out.logits;
    return Float32Array.from(data.subarray((dims[1] - 1) * dims[2]));
  }
  return {
    async hear(mel) { [heard] = Object.values(await listener.run({ input_features: new ort.Tensor('float32', mel, [1, 80, 3000]) })); },
    start: (tokens) => step(tokens, true),
    next: (token) => step([token], false),
    /** Where the model looks while writing each token: rows from `from`, over the first `frames` 20 ms steps, evened out. */
    async looks(tokens, from, rows, frames) {
      const out = await run(tokens, true, looking), sum = new Float32Array(rows * frames), n = tokens.length;
      for (const [l, h] of follow) {
        const { data, dims } = out[`cross_attentions.${l}`], F = dims[3], m = new Float32Array(rows * frames);
        for (let r = 0; r < rows; r++) for (let f = 0; f < frames; f++) {
          const at = (h * n + from + r) * F, near = [];
          for (let k = -3; k <= 3; k++) near.push(data[at + Math.max(0, Math.min(frames - 1, f + k))]);
          m[r * frames + f] = near.sort((a, b) => a - b)[3];
        }
        for (let f = 0; f < frames; f++) { // compare each moment across the tokens
          let mean = 0, sq = 0;
          for (let r = 0; r < rows; r++) mean += m[r * frames + f] / rows;
          for (let r = 0; r < rows; r++) sq += (m[r * frames + f] - mean) ** 2 / rows;
          for (let r = 0; r < rows; r++) sum[r * frames + f] += (m[r * frames + f] - mean) / (Math.sqrt(sq) + 1e-9) / follow.length;
        }
      }
      return sum;
    },
  };
}

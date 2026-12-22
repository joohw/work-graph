// Runs the code of one exec node. The parent sends { code, inputs } on stdin and reads one JSON reply from stdout.
// Anything the user code prints goes to stderr, so it cannot corrupt the reply.
const emit = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { code, inputs } = JSON.parse(Buffer.concat(chunks).toString('utf8'));

// new Function puts two lines of its own in front of the user's code.
const WRAPPER_LINES = 2;

let out;
try {
  const result = new Function('inputs', code)(inputs);
  out = result === undefined ? { ok: true, hasValue: false } : { ok: true, hasValue: true, value: result };
} catch (err) {
  const match = /<anonymous>:(\d+):\d+/.exec(err?.stack ?? '');
  const line = match ? Number(match[1]) - WRAPPER_LINES : undefined;
  out = { ok: false, message: err instanceof Error ? err.message : String(err), line: line >= 1 ? line : undefined };
}

emit(JSON.stringify(out));

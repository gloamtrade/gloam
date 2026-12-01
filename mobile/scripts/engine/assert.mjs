/** circomlibjs asserts its own inputs; Node's assert module isn't in a browser. */
export default function assert(ok, message) {
  if (!ok) throw new Error(message || 'Assertion failed');
}

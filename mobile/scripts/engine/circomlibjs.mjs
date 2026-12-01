/**
 * The SDK uses only circomlibjs's buildPoseidon (the same constants as the
 * circuits). Importing the whole package would pull in every other primitive and
 * both constant tables; this keeps the one the SDK calls.
 */
export { buildPoseidon } from '../../node_modules/circomlibjs/src/poseidon_wasm.js';

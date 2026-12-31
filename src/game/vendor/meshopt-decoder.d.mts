// Types for the vendored meshoptimizer decoder (meshopt-decoder.mjs),
// matching the upstream meshoptimizer package declaration.
export const MeshoptDecoder: {
  supported: boolean;
  ready: Promise<void>;
  decodeVertexBuffer: (target: Uint8Array, count: number, size: number, source: Uint8Array, filter?: string) => void;
  decodeIndexBuffer: (target: Uint8Array, count: number, size: number, source: Uint8Array) => void;
  decodeIndexSequence: (target: Uint8Array, count: number, size: number, source: Uint8Array) => void;
  decodeGltfBuffer: (target: Uint8Array, count: number, size: number, source: Uint8Array, mode: string, filter?: string) => void;
  useWorkers: (count: number) => void;
  decodeGltfBufferAsync: (count: number, size: number, source: Uint8Array, mode: string, filter?: string) => Promise<Uint8Array>;
};

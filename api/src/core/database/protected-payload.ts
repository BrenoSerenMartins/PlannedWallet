export type ProtectedPayloadOperation =
  | { entity: string; operation: 'read' }
  | { entity: string; operation: 'write'; recordId: string; value: unknown };

export interface ProtectedPayloadCodec {
  encode(entity: string, recordId: string, value: unknown): Promise<object>;
  decode(entity: string, recordId: string, ciphertext: object): Promise<unknown>;
}

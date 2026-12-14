// 시험 전용 PNG 생성기(png.fixture.ts)가 쓰는 node:zlib의 최소 선언. @types/node 없이 타입 검사를 통과시킨다.
declare module 'node:zlib' {
  export function deflateSync(buf: Uint8Array): Uint8Array
}

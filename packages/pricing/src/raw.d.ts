// Vite/Vitest의 ?raw 가져오기(파일 내용을 문자열로). 이 패키지는 Node 타입을 두지 않는다.
declare module '*?raw' {
  const text: string
  export default text
}

<template>
  <main>
    <h1 class="brand">
      <img
        src="/munora-lockup.svg"
        alt="MUNORA"
        width="1315"
        height="238"
      >
    </h1>
    <p
      class="slogan"
      lang="en"
    >
      Build Your Business Flow.
    </p>
  </main>
</template>

<style scoped>
:global(body) {
  margin: 0;
}

/* 브랜드 네이비 #101c2e. 어두운 배경용 로고 변형은 아직 없으므로 배경을 흰색으로 고정한다. */
main {
  min-height: 100dvh;
  display: grid;
  place-content: center;
  justify-items: center;
  background: #fff;
  color: #101c2e;
  font-family: system-ui, sans-serif;
}

.brand {
  margin: 0;
}

.brand img {
  display: block;
  width: min(360px, 80vw);
  height: auto;
}

.slogan {
  color: #5b5f68;
  letter-spacing: 0.06em;
}
</style>

<template>
  <main>
    <h1 class="brand">
      <img
        src="/munora-symbol.svg"
        alt=""
        width="64"
        height="60"
      >
      MUNORA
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

/* 브랜드 네이비 #131e2f. 어두운 배경용 로고 변형은 아직 없으므로 배경을 흰색으로 고정한다. */
main {
  min-height: 100dvh;
  display: grid;
  place-content: center;
  justify-items: center;
  background: #fff;
  color: #131e2f;
  font-family: system-ui, sans-serif;
}

.brand {
  display: flex;
  align-items: center;
  gap: 1rem;
  margin: 0;
  font-size: 2.5rem;
  letter-spacing: 0.08em;
}

.slogan {
  color: #5b5f68;
  letter-spacing: 0.06em;
}
</style>

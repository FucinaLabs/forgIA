export function useAccountSecurity() {
  const { identity, refreshIdentity } = useIdentity();
  const { run, busy, error } = useAction();
  const credentials = reactive({ password: "" });
  const verification = reactive({ code: "" });
  const qr = ref("");
  const secret = ref("");
  const backupCodes = ref<string[]>([]);
  const verified = ref(false);
  const enrolling = computed(() => identity.value?.state === "enroll");
  let active = true;

  async function enable() {
    await run(async () => {
      const result = await $fetch<{ totpURI: string; backupCodes: string[] }>(
        "/api/auth/two-factor/enable",
        {
          method: "POST",
          body: { password: credentials.password, method: "totp" },
          retry: 0,
        },
      );
      credentials.password = "";
      if (!active) return;
      const { toDataURL } = await import("qrcode");
      const image = await toDataURL(result.totpURI, { margin: 2, width: 224 });
      if (!active) return;
      qr.value = image;
      secret.value = new URL(result.totpURI).searchParams.get("secret") || "";
      backupCodes.value = result.backupCodes;
    });
  }
  async function verify() {
    await run(async () => {
      await $fetch("/api/auth/two-factor/verify-totp", {
        method: "POST",
        body: { code: verification.code },
        retry: 0,
      });
      await refreshIdentity();
      if (!active) return;
      qr.value = secret.value = verification.code = "";
      verified.value = true;
    });
  }
  async function regenerate() {
    await run(async () => {
      const result = await $fetch<{ backupCodes: string[] }>(
        "/api/auth/two-factor/generate-backup-codes",
        {
          method: "POST",
          body: { password: credentials.password },
          retry: 0,
        },
      );
      credentials.password = "";
      if (!active) return;
      backupCodes.value = result.backupCodes;
      verified.value = true;
    });
  }
  onScopeDispose(() => {
    active = false;
    credentials.password = verification.code = qr.value = secret.value = "";
    backupCodes.value = [];
  });

  return {
    credentials,
    verification,
    qr,
    secret,
    backupCodes,
    verified,
    enrolling,
    busy,
    error,
    enable,
    verify,
    regenerate,
  };
}

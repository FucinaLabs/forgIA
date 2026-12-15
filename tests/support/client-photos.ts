import assert from "node:assert/strict";
import sharp from "sharp";
import type { APIRequestContext } from "@playwright/test";
export async function verifyClientPhotos(
  admin: APIRequestContext,
  member: APIRequestContext,
  anonymous: APIRequestContext,
  stale: APIRequestContext,
) {
  const created = await admin.post("/api/clients", {
    data: { name: "Foto cliente test", description: "fixture immagine" },
  });
  assert.equal(created.status(), 201, await created.text());
  const { id } = await created.json();
  const detail = async () => (await admin.get(`/api/clients/${id}`)).json();
  const png = await sharp({
    create: { width: 900, height: 600, channels: 3, background: "#176b58" },
  })
    .png()
    .toBuffer();
  const upload = (
    actor: APIRequestContext,
    revision: number,
    data = png,
    type = "image/png",
  ) =>
    actor.put(`/api/clients/${id}/photo?revision=${revision}`, {
      headers: { "content-type": type },
      data,
    });
  let current = await detail();
  assert.equal(current.hasPhoto, false);
  assert.equal((await upload(anonymous, current.revision)).status(), 401);
  assert.equal((await upload(stale, current.revision)).status(), 403);
  assert.equal((await upload(member, current.revision)).status(), 404);
  assert.equal(
    (
      await upload(
        admin,
        current.revision,
        Buffer.from("<svg/>"),
        "image/svg+xml",
      )
    ).status(),
    415,
  );
  assert.equal(
    (await upload(admin, current.revision, Buffer.from("<svg/>"))).status(),
    400,
  );
  assert.equal(
    (
      await upload(admin, current.revision, Buffer.alloc(2 * 1024 * 1024 + 1))
    ).status(),
    413,
  );
  assert.equal((await upload(admin, current.revision)).status(), 200);
  const image = await admin.get(`/api/clients/${id}/photo`);
  assert.equal(image.status(), 200);
  assert.equal(image.headers()["content-type"], "image/webp");
  assert.match(image.headers()["cache-control"]!, /no-store/);
  const meta = await sharp(await image.body()).metadata();
  assert.ok(meta.width! <= 512 && meta.height! <= 512);
  assert.equal(meta.exif, undefined);
  assert.equal((await member.get(`/api/clients/${id}/photo`)).status(), 404);
  assert.equal((await upload(admin, current.revision)).status(), 409);
  current = await detail();
  assert.equal(current.hasPhoto, true);
  assert.equal(
    (
      await admin.post(`/api/clients/${id}/delete`, {
        data: { revision: current.revision },
      })
    ).status(),
    200,
  );
  current = await detail();
  assert.equal(current.hasPhoto, true);
  assert.equal((await upload(admin, current.revision)).status(), 409);
  assert.equal(
    (
      await admin.post(`/api/clients/${id}/restore`, {
        data: { revision: current.revision },
      })
    ).status(),
    200,
  );
  current = await detail();
  assert.equal(
    (
      await admin.delete(`/api/clients/${id}/photo`, {
        data: { revision: current.revision },
      })
    ).status(),
    200,
  );
  assert.equal((await detail()).hasPhoto, false);
  assert.equal((await admin.get(`/api/clients/${id}/photo`)).status(), 404);
  for (const action of ["delete", "purge"]) {
    current = await detail();
    assert.equal(
      (
        await admin.post(`/api/clients/${id}/${action}`, {
          data: { revision: current.revision },
        })
      ).status(),
      200,
    );
  }
}

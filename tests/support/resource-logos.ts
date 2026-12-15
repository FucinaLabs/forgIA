import assert from "node:assert/strict";
import sharp from "sharp";
import type { APIRequestContext } from "@playwright/test";
export async function verifyResourceLogos(
  admin: APIRequestContext,
  member: APIRequestContext,
  anonymous: APIRequestContext,
  stale: APIRequestContext,
) {
  const image = await sharp({
    create: { width: 64, height: 64, channels: 3, background: "#176b58" },
  })
    .png()
    .toBuffer();
  const identity = await (await admin.get("/api/identity")).json();
  const company = identity.companies.find(
    (c: { id: string }) => c.id === identity.companyId,
  );
  const companyPath = `/api/companies/${company.id}/photo`;
  const upload = (actor: APIRequestContext, path: string, revision: number) =>
    actor.put(path + `?revision=${revision}`, {
      headers: { "content-type": "image/png" },
      data: image,
    });
  assert.equal(
    (await upload(anonymous, companyPath, company.revision)).status(),
    401,
  );
  assert.equal(
    (await upload(stale, companyPath, company.revision)).status(),
    403,
  );
  assert.equal(
    (await upload(member, companyPath, company.revision)).status(),
    403,
  );
  assert.equal(
    (await upload(admin, companyPath, company.revision)).status(),
    200,
  );
  assert.equal(
    (await upload(admin, companyPath, company.revision)).status(),
    409,
  );
  const read = await member.get(companyPath);
  assert.equal(read.status(), 200);
  assert.equal(read.headers()["content-type"], "image/webp");
  assert.match(read.headers()["cache-control"]!, /no-store/);
  const other = await (
    await admin.post("/api/companies", {
      data: { name: "Azienda logo isolata" },
    })
  ).json();
  assert.equal(
    (await member.get(`/api/companies/${other.id}/photo`)).status(),
    404,
  );
  const client = await (
    await admin.post("/api/clients", {
      data: { name: "Cliente logo progetto", description: "" },
    })
  ).json();
  const project = await (
    await admin.post("/api/projects", {
      data: { name: "Logo progetto", description: "", clientId: client.id },
    })
  ).json();
  const projectPath = `/api/projects/${project.id}`;
  const current = await (await admin.get(projectPath)).json();
  assert.equal(
    (await upload(member, projectPath + "/photo", current.revision)).status(),
    404,
  );
  assert.equal(
    (await upload(admin, projectPath + "/photo", current.revision)).status(),
    200,
  );
  assert.equal(
    (await upload(admin, projectPath + "/photo", current.revision)).status(),
    409,
  );
  assert.equal((await member.get(projectPath + "/photo")).status(), 404);
  assert.equal(
    (
      await admin.get(projectPath + "/photo", {
        headers: { "x-forgia-company": other.id },
      })
    ).status(),
    404,
  );
  assert.equal((await admin.get(projectPath + "/photo")).status(), 200);
  let updated = await (await admin.get(projectPath)).json();
  assert.equal(updated.hasPhoto, true);
  assert.equal(
    (
      await admin.delete(projectPath + "/photo", {
        data: { revision: updated.revision },
      })
    ).status(),
    200,
  );
  assert.equal((await admin.get(projectPath + "/photo")).status(), 404);
  for (const path of [projectPath, `/api/clients/${client.id}`]) {
    for (const action of ["delete", "purge"]) {
      updated = await (await admin.get(path)).json();
      assert.equal(
        (
          await admin.post(path + "/" + action, {
            data: { revision: updated.revision },
          })
        ).status(),
        200,
      );
    }
  }
  assert.equal(
    (
      await admin.delete(companyPath, {
        data: { revision: company.revision + 1 },
      })
    ).status(),
    200,
  );
}

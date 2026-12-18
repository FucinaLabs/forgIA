import { currentOrganizationId } from "../../lib/database";
import {
  assertUuid,
  deleteStorageDir,
  deleteStorageFile,
  readEncryptedStorageFile,
  storageFilePath,
  writeEncryptedStorageFile,
} from "../../lib/file-storage";

export { currentOrganizationId };

function attachmentSegments(
  companyId: string,
  interviewId: string,
  attachmentId: string,
) {
  assertUuid(companyId, "companyId");
  assertUuid(interviewId, "interviewId");
  assertUuid(attachmentId, "attachmentId");
  return ["interviews", companyId, interviewId, `${attachmentId}.enc`];
}

function attachmentAad(
  companyId: string,
  interviewId: string,
  attachmentId: string,
) {
  return `${companyId}:${interviewId}:${attachmentId}`;
}

export function attachmentFilePath(
  companyId: string,
  interviewId: string,
  attachmentId: string,
) {
  return storageFilePath(
    attachmentSegments(companyId, interviewId, attachmentId),
  );
}

export function writeEncryptedAttachmentFile(
  companyId: string,
  interviewId: string,
  attachmentId: string,
  payload: Buffer,
) {
  return writeEncryptedStorageFile(
    attachmentSegments(companyId, interviewId, attachmentId),
    "interview-attachment",
    attachmentAad(companyId, interviewId, attachmentId),
    payload,
  );
}

export function readEncryptedAttachmentFile(
  companyId: string,
  interviewId: string,
  attachmentId: string,
) {
  return readEncryptedStorageFile(
    attachmentSegments(companyId, interviewId, attachmentId),
    "interview-attachment",
    attachmentAad(companyId, interviewId, attachmentId),
  );
}

export function deleteEncryptedAttachmentFile(
  companyId: string,
  interviewId: string,
  attachmentId: string,
) {
  return deleteStorageFile(
    attachmentSegments(companyId, interviewId, attachmentId),
  );
}

export function deleteEncryptedInterviewDir(
  companyId: string,
  interviewId: string,
) {
  assertUuid(companyId, "companyId");
  assertUuid(interviewId, "interviewId");
  return deleteStorageDir(["interviews", companyId, interviewId]);
}

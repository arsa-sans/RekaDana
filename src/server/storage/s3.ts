import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

function getS3Client(): S3Client {
  const endpoint = process.env.AWS_ENDPOINT_URL_S3;
  const region = process.env.AWS_REGION ?? "ap-southeast-1";
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "Konfigurasi object storage tidak lengkap. Pastikan AWS_ENDPOINT_URL_S3, AWS_ACCESS_KEY_ID, dan AWS_SECRET_ACCESS_KEY sudah diisi."
    );
  }

  return new S3Client({
    endpoint,
    region,
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true,
  });
}

export function getStorageBucket(): string {
  const bucket = process.env.NEON_STORAGE_BUCKET;
  if (!bucket) {
    throw new Error(
      "NEON_STORAGE_BUCKET belum dikonfigurasi di environment variables."
    );
  }
  return bucket;
}

export async function uploadObject(
  objectKey: string,
  body: Uint8Array,
  contentType: string
): Promise<void> {
  const client = getS3Client();
  const bucket = getStorageBucket();

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      Body: body,
      ContentType: contentType,
      // Private by default — no ACL, bucket controls access via credentials.
    })
  );
}

export async function createPresignedDownloadUrl(
  objectKey: string,
  expiresInSeconds = 300
): Promise<string> {
  const client = getS3Client();
  const bucket = getStorageBucket();

  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: objectKey,
  });

  return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
}

export async function deleteObject(objectKey: string): Promise<void> {
  const client = getS3Client();
  const bucket = getStorageBucket();

  await client.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: objectKey,
    })
  );
}

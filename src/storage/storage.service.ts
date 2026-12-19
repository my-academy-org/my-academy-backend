import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import 'dotenv/config';

// Backblaze B2 through its S3-compatible API.
@Injectable()
export class StorageService {
  private client?: S3Client;

  // Created on first use so the app still boots without B2 credentials.
  private get s3(): S3Client {
    if (!this.client) {
      const keyId = process.env.B2_KEY_ID;
      const applicationKey = process.env.B2_APPLICATION_KEY;
      if (!keyId || !applicationKey || !process.env.B2_BUCKET) {
        throw new ServiceUnavailableException('خدمة تخزين الملفات غير مهيأة');
      }

      this.client = new S3Client({
        region: this.region,
        endpoint: this.endpoint,
        credentials: { accessKeyId: keyId, secretAccessKey: applicationKey },
        // The bucket name has capitals, which is not a valid host name.
        forcePathStyle: true,
        // B2 rejects the checksum headers the SDK adds by default.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    }
    return this.client;
  }

  private get bucket(): string {
    return process.env.B2_BUCKET!;
  }

  private get region(): string {
    return process.env.B2_REGION ?? 'eu-central-003';
  }

  private get endpoint(): string {
    return (
      process.env.B2_ENDPOINT ?? `https://s3.${this.region}.backblazeb2.com`
    );
  }

  // Where the object lives. The bucket is private, so this is a reference,
  // not a playable link: the file is only served through getDownloadUrl().
  objectUrl(key: string) {
    return `${this.endpoint}/${this.bucket}/${key}`;
  }

  // URL the browser PUTs the file to, sending the same Content-Type.
  getUploadUrl(key: string, contentType: string, expiresIn: number) {
    return getSignedUrl(
      this.s3,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
      { expiresIn },
    );
  }

  // URL the browser GETs the file from, straight from Backblaze (Range
  // requests included). Signed locally: no request is made to Backblaze.
  getDownloadUrl(key: string, expiresIn: number) {
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn },
    );
  }

  // Returns null when the object does not exist.
  async head(key: string) {
    try {
      const object = await this.s3.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return { size: object.ContentLength ?? 0, type: object.ContentType };
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode === 404) {
        return null;
      }
      throw error;
    }
  }

  async upload(key: string, body: Buffer, contentType: string) {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async delete(key: string) {
    await this.s3.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  // Every object whose key starts with `prefix`, with its size in bytes.
  async list(prefix: string) {
    const objects = new Map<string, number>();
    let token: string | undefined;
    do {
      const page = await this.s3.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      for (const object of page.Contents ?? []) {
        if (object.Key) {
          objects.set(object.Key, object.Size ?? 0);
        }
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return objects;
  }

  // Deletes every object whose key starts with `prefix`.
  async deletePrefix(prefix: string) {
    let token: string | undefined;
    do {
      const page = await this.s3.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [o.Key] : []));
      // One by one: a bulk delete has to send the checksum header that the
      // client is set up to leave out.
      for (let i = 0; i < keys.length; i += 10) {
        await Promise.all(keys.slice(i, i + 10).map((key) => this.delete(key)));
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
}

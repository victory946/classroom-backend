import express from "express";
import { and, desc, eq } from "drizzle-orm";

import { db } from "../db/index.js";
import {
  classMaterials,
  classes,
  enrollments,
  type ClassMaterialAttachment,
} from "../db/schema/app.js";
import { requireRole, type AppRole } from "../middleware/auth.js";

const router = express.Router();
const maxAttachments = 8;
const maxAttachmentBytes = 20 * 1024 * 1024;
const allowedMimeTypes = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
  "application/rtf",
  "text/rtf",
  "text/plain",
  "text/csv",
]);

type MaterialInput = {
  title: string;
  content: string;
  attachments: ClassMaterialAttachment[];
};

const parseMaterialInput = (body: unknown): MaterialInput | null => {
  if (!body || typeof body !== "object") return null;

  const input = body as Record<string, unknown>;
  if (typeof input.title !== "string" || typeof input.content !== "string") {
    return null;
  }

  const title = input.title.trim();
  const content = input.content.trim();
  const attachments = input.attachments ?? [];

  if (
    title.length === 0 ||
    title.length > 160 ||
    content.length > 50000 ||
    !Array.isArray(attachments) ||
    attachments.length > maxAttachments ||
    (content.length === 0 && attachments.length === 0)
  ) {
    return null;
  }

  const validAttachments = attachments.every((attachment) => {
    if (!attachment || typeof attachment !== "object") return false;
    const file = attachment as Record<string, unknown>;
    if (
      typeof file.name !== "string" ||
      file.name.length === 0 ||
      file.name.length > 200 ||
      typeof file.url !== "string" ||
      typeof file.publicId !== "string" ||
      file.publicId.length === 0 ||
      file.publicId.length > 255 ||
      typeof file.mimeType !== "string" ||
      typeof file.bytes !== "number" ||
      !Number.isInteger(file.bytes) ||
      file.bytes < 1 ||
      file.bytes > maxAttachmentBytes ||
      !allowedMimeTypes.has(file.mimeType)
    ) {
      return false;
    }

    try {
      const url = new URL(file.url);
      return url.protocol === "https:" && url.hostname === "res.cloudinary.com";
    } catch {
      return false;
    }
  });

  if (!validAttachments) return null;

  return {
    title,
    content,
    attachments: attachments as ClassMaterialAttachment[],
  };
};

const getClassAccess = async (
  classId: number,
  userId: string,
  role: AppRole
): Promise<"missing" | "forbidden" | "allowed"> => {
  const [classRecord] = await db
    .select({ teacherId: classes.teacherId })
    .from(classes)
    .where(eq(classes.id, classId));

  if (!classRecord) return "missing";
  if (role === "admin") return "allowed";
  if (role === "teacher") {
    return classRecord.teacherId === userId ? "allowed" : "forbidden";
  }

  const [enrollment] = await db
    .select({ id: enrollments.id })
    .from(enrollments)
    .where(
      and(eq(enrollments.classId, classId), eq(enrollments.studentId, userId))
    );

  return enrollment ? "allowed" : "forbidden";
};

const sendAccessError = (
  access: "missing" | "forbidden",
  res: express.Response
) =>
  access === "missing"
    ? res.status(404).json({ error: "Class not found" })
    : res.status(403).json({ error: "Join this class to access its materials" });

router.get("/:classId/materials", async (req, res) => {
  const currentUser = req.user;
  const classId = Number(req.params.classId);

  if (!currentUser) {
    return res.status(401).json({ error: "Authentication required" });
  }
  if (!Number.isInteger(classId) || classId < 1) {
    return res.status(400).json({ error: "Invalid class id" });
  }

  try {
    const access = await getClassAccess(
      classId,
      currentUser.id,
      currentUser.role
    );
    if (access !== "allowed") return sendAccessError(access, res);

    const materials = await db
      .select()
      .from(classMaterials)
      .where(eq(classMaterials.classId, classId))
      .orderBy(desc(classMaterials.createdAt));

    res.status(200).json({ data: materials });
  } catch (error) {
    console.error("GET class materials error:", error);
    res.status(500).json({ error: "Failed to fetch class materials" });
  }
});

router.post(
  "/:classId/materials",
  requireRole("admin", "teacher"),
  async (req, res) => {
    const currentUser = req.user;
    const classId = Number(req.params.classId);
    const input = parseMaterialInput(req.body);

    if (!currentUser) {
      return res.status(401).json({ error: "Authentication required" });
    }
    if (!Number.isInteger(classId) || classId < 1) {
      return res.status(400).json({ error: "Invalid class id" });
    }
    if (!input) {
      return res.status(400).json({ error: "Invalid material details" });
    }

    try {
      const access = await getClassAccess(
        classId,
        currentUser.id,
        currentUser.role
      );
      if (access !== "allowed") return sendAccessError(access, res);

      const [material] = await db
        .insert(classMaterials)
        .values({
          classId,
          createdBy: currentUser.id,
          ...input,
        })
        .returning();

      if (!material) {
        return res.status(500).json({ error: "Failed to create material" });
      }

      res.status(201).json({ data: material });
    } catch (error) {
      console.error("POST class material error:", error);
      res.status(500).json({ error: "Failed to create class material" });
    }
  }
);

router.put(
  "/:classId/materials/:materialId",
  requireRole("admin", "teacher"),
  async (req, res) => {
    const currentUser = req.user;
    const classId = Number(req.params.classId);
    const materialId = Number(req.params.materialId);
    const input = parseMaterialInput(req.body);

    if (!currentUser) {
      return res.status(401).json({ error: "Authentication required" });
    }
    if (
      !Number.isInteger(classId) ||
      classId < 1 ||
      !Number.isInteger(materialId) ||
      materialId < 1
    ) {
      return res.status(400).json({ error: "Invalid material id" });
    }
    if (!input) {
      return res.status(400).json({ error: "Invalid material details" });
    }

    try {
      const access = await getClassAccess(
        classId,
        currentUser.id,
        currentUser.role
      );
      if (access !== "allowed") return sendAccessError(access, res);

      const [material] = await db
        .update(classMaterials)
        .set(input)
        .where(
          and(
            eq(classMaterials.id, materialId),
            eq(classMaterials.classId, classId)
          )
        )
        .returning();

      if (!material) {
        return res.status(404).json({ error: "Class material not found" });
      }

      res.status(200).json({ data: material });
    } catch (error) {
      console.error("PUT class material error:", error);
      res.status(500).json({ error: "Failed to update class material" });
    }
  }
);

router.delete(
  "/:classId/materials/:materialId",
  requireRole("admin", "teacher"),
  async (req, res) => {
    const currentUser = req.user;
    const classId = Number(req.params.classId);
    const materialId = Number(req.params.materialId);

    if (!currentUser) {
      return res.status(401).json({ error: "Authentication required" });
    }
    if (
      !Number.isInteger(classId) ||
      classId < 1 ||
      !Number.isInteger(materialId) ||
      materialId < 1
    ) {
      return res.status(400).json({ error: "Invalid material id" });
    }

    try {
      const access = await getClassAccess(
        classId,
        currentUser.id,
        currentUser.role
      );
      if (access !== "allowed") return sendAccessError(access, res);

      const [material] = await db
        .delete(classMaterials)
        .where(
          and(
            eq(classMaterials.id, materialId),
            eq(classMaterials.classId, classId)
          )
        )
        .returning({ id: classMaterials.id });

      if (!material) {
        return res.status(404).json({ error: "Class material not found" });
      }

      res.status(200).json({ data: material });
    } catch (error) {
      console.error("DELETE class material error:", error);
      res.status(500).json({ error: "Failed to delete class material" });
    }
  }
);

export default router;

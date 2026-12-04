import express from "express";
import { randomBytes } from "node:crypto";
import {
  and,
  desc,
  eq,
  getTableColumns,
  ilike,
  or,
  sql,
} from "drizzle-orm";

import { db } from "../db/index.js";
import {
  classes,
  departments,
  enrollments,
  subjects,
} from "../db/schema/app.js";
import { user } from "../db/schema/auth.js";
import { requireRole } from "../middleware/auth.js";

const router = express.Router();
const { inviteCode: _inviteCode, ...classColumns } = getTableColumns(classes);

router.get("/", async (req, res) => {
  try {
    const currentUser = req.user;
    if (!currentUser) {
      return res.status(401).json({ error: "Authentication required" });
    }

    const { search, subject, teacher, page = 1, limit = 10 } = req.query;
    const currentPage = Math.max(1, parseInt(String(page), 10) || 1);
    const limitPerPage = Math.min(
      Math.max(1, parseInt(String(limit), 10) || 10),
      100
    );
    const offset = (currentPage - 1) * limitPerPage;
    const filterConditions = [];

    if (search) {
      filterConditions.push(ilike(classes.name, `%${search}%`));
    }

    if (subject) {
      const subjectPattern = `%${String(subject).replace(/[%_]/g, "\\$&")}%`;
      filterConditions.push(ilike(subjects.name, subjectPattern));
    }

    if (teacher) {
      const teacherPattern = `%${String(teacher).replace(/[%_]/g, "\\$&")}%`;
      filterConditions.push(ilike(user.name, teacherPattern));
    }

    if (currentUser.role === "teacher") {
      filterConditions.push(eq(classes.teacherId, currentUser.id));
    } else if (currentUser.role === "student") {
      filterConditions.push(eq(classes.status, "active"));
    }

    const whereClause =
      filterConditions.length > 0 ? and(...filterConditions) : undefined;

    const countResult = await db
      .select({ count: sql<number>`count(*)` })
      .from(classes)
      .leftJoin(subjects, eq(classes.subjectId, subjects.id))
      .leftJoin(user, eq(classes.teacherId, user.id))
      .where(whereClause);

    const totalCount = countResult[0]?.count ?? 0;
    const classesList = await db
      .select({
        ...classColumns,
        subject: {
          ...getTableColumns(subjects),
        },
        teacher: {
          id: user.id,
          name: user.name,
          email: user.email,
          image: user.image,
        },
      })
      .from(classes)
      .leftJoin(subjects, eq(classes.subjectId, subjects.id))
      .leftJoin(user, eq(classes.teacherId, user.id))
      .where(whereClause)
      .orderBy(desc(classes.createdAt))
      .limit(limitPerPage)
      .offset(offset);

    res.status(200).json({
      data: classesList,
      pagination: {
        page: currentPage,
        limit: limitPerPage,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limitPerPage),
      },
    });
  } catch (error) {
    console.error("GET /classes error:", error);
    res.status(500).json({ error: "Failed to get classes" });
  }
});

router.get("/:id/users", async (req, res) => {
  const currentUser = req.user;
  if (!currentUser) {
    return res.status(401).json({ error: "Authentication required" });
  }
  if (currentUser.role === "student") {
    return res.status(403).json({ error: "Insufficient permissions" });
  }

  const classId = Number(req.params.id);
  if (!Number.isFinite(classId)) {
    return res.status(400).json({ error: "Invalid class id" });
  }

  try {
    const [classRecord] = await db
      .select({ teacherId: classes.teacherId })
      .from(classes)
      .where(eq(classes.id, classId));

    if (
      !classRecord ||
      (currentUser.role === "teacher" &&
        classRecord.teacherId !== currentUser.id)
    ) {
      return res.status(404).json({ error: "Class not found" });
    }

    const page = Math.max(1, parseInt(String(req.query.page ?? 1), 10) || 1);
    const limit = Math.min(
      Math.max(1, parseInt(String(req.query.limit ?? 10), 10) || 10),
      100
    );
    const whereClause = and(
      eq(enrollments.classId, classId),
      eq(user.role, "student")
    );

    const [countResult, students] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)` })
        .from(enrollments)
        .innerJoin(user, eq(enrollments.studentId, user.id))
        .where(whereClause),
      db
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          image: user.image,
        })
        .from(enrollments)
        .innerJoin(user, eq(enrollments.studentId, user.id))
        .where(whereClause)
        .orderBy(desc(enrollments.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
    ]);

    const total = countResult[0]?.count ?? 0;
    res.status(200).json({
      data: students,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("GET /classes/:id/users error:", error);
    res.status(500).json({ error: "Failed to fetch class students" });
  }
});

router.get("/:id", async (req, res) => {
  const currentUser = req.user;
  if (!currentUser) {
    return res.status(401).json({ error: "Authentication required" });
  }

  const classId = Number(req.params.id);
  if (!Number.isFinite(classId)) {
    return res.status(400).json({ error: "Invalid class id" });
  }

  try {
    const [classDetails] = await db
      .select({
        ...classColumns,
        subject: {
          ...getTableColumns(subjects),
        },
        department: {
          ...getTableColumns(departments),
        },
        teacher: {
          id: user.id,
          name: user.name,
          email: user.email,
          image: user.image,
        },
      })
      .from(classes)
      .leftJoin(subjects, eq(classes.subjectId, subjects.id))
      .leftJoin(user, eq(classes.teacherId, user.id))
      .leftJoin(departments, eq(subjects.departmentId, departments.id))
      .where(eq(classes.id, classId));

    if (
      !classDetails ||
      (currentUser.role === "teacher" &&
        classDetails.teacherId !== currentUser.id) ||
      (currentUser.role === "student" && classDetails.status !== "active")
    ) {
      return res.status(404).json({ error: "Class not found" });
    }

    if (currentUser.role === "student") {
      const [enrollment] = await db
        .select({ id: enrollments.id })
        .from(enrollments)
        .where(
          and(
            eq(enrollments.classId, classId),
            eq(enrollments.studentId, currentUser.id)
          )
        );

      return res.status(200).json({
        data: { ...classDetails, isEnrolled: Boolean(enrollment) },
      });
    }

    const [invite] = await db
      .select({ inviteCode: classes.inviteCode })
      .from(classes)
      .where(eq(classes.id, classId));

    res.status(200).json({
      data: { ...classDetails, inviteCode: invite?.inviteCode },
    });
  } catch (error) {
    console.error("GET /classes/:id error:", error);
    res.status(500).json({ error: "Failed to fetch class details" });
  }
});

router.post("/", requireRole("admin", "teacher"), async (req, res) => {
  try {
    const currentUser = req.user;
    if (!currentUser) {
      return res.status(401).json({ error: "Authentication required" });
    }

    const teacherId =
      currentUser.role === "teacher" ? currentUser.id : req.body.teacherId;

    if (currentUser.role === "admin") {
      const [teacher] = await db
        .select({ id: user.id, role: user.role })
        .from(user)
        .where(eq(user.id, teacherId));

      if (!teacher || teacher.role !== "teacher") {
        return res.status(400).json({ error: "A valid teacher is required" });
      }
    }

    const [createdClass] = await db
      .insert(classes)
      .values({
        subjectId: req.body.subjectId,
        teacherId,
        name: req.body.name,
        bannerCldPubId: req.body.bannerCldPubId,
        bannerUrl: req.body.bannerUrl,
        capacity: req.body.capacity,
        description: req.body.description,
        status: req.body.status,
        inviteCode: randomBytes(8).toString("base64url"),
        schedules: [],
      })
      .returning({ id: classes.id });

    if (!createdClass) {
      return res.status(500).json({ error: "Failed to create class" });
    }

    res.status(201).json({ data: createdClass });
  } catch (error) {
    console.error("POST /classes error:", error);
    res.status(500).json({ error: "Failed to create class" });
  }
});

export default router;

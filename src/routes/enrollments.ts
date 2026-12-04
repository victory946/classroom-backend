import express from "express";
import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";

import { db } from "../db/index.js";
import { classes, departments, enrollments, subjects, user } from "../db/schema/index.js";
import { requireRole } from "../middleware/auth.js";

const router = express.Router();

const getEnrollmentDetails = async (enrollmentId: number) => {
  const [enrollment] = await db
    .select({
      ...getTableColumns(enrollments),
      class: {
        id: classes.id,
        name: classes.name,
        description: classes.description,
        status: classes.status,
        capacity: classes.capacity,
      },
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
    .from(enrollments)
    .leftJoin(classes, eq(enrollments.classId, classes.id))
    .leftJoin(subjects, eq(classes.subjectId, subjects.id))
    .leftJoin(departments, eq(subjects.departmentId, departments.id))
    .leftJoin(user, eq(classes.teacherId, user.id))
    .where(eq(enrollments.id, enrollmentId));

  return enrollment;
};

router.get("/", async (req, res) => {
  const currentUser = req.user;
  if (!currentUser) {
    return res.status(401).json({ error: "Authentication required" });
  }

  try {
    const page = Math.max(1, parseInt(String(req.query.page ?? 1), 10) || 1);
    const limit = Math.min(
      Math.max(1, parseInt(String(req.query.limit ?? 10), 10) || 10),
      100
    );
    const conditions =
      currentUser.role === "student"
        ? [eq(enrollments.studentId, currentUser.id)]
        : currentUser.role === "teacher"
          ? [eq(classes.teacherId, currentUser.id)]
          : [];
    const whereClause = conditions.length ? and(...conditions) : undefined;

    const [countResult, enrollmentList] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)` })
        .from(enrollments)
        .leftJoin(classes, eq(enrollments.classId, classes.id))
        .where(whereClause),
      db
        .select({
          ...getTableColumns(enrollments),
          class: {
            id: classes.id,
            name: classes.name,
            description: classes.description,
            status: classes.status,
            capacity: classes.capacity,
            bannerUrl: classes.bannerUrl,
          },
          subject: {
            id: subjects.id,
            name: subjects.name,
            code: subjects.code,
          },
          department: {
            id: departments.id,
            name: departments.name,
          },
          teacher: {
            id: user.id,
            name: user.name,
          },
        })
        .from(enrollments)
        .leftJoin(classes, eq(enrollments.classId, classes.id))
        .leftJoin(subjects, eq(classes.subjectId, subjects.id))
        .leftJoin(departments, eq(subjects.departmentId, departments.id))
        .leftJoin(user, eq(classes.teacherId, user.id))
        .where(whereClause)
        .orderBy(desc(enrollments.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
    ]);

    const total = countResult[0]?.count ?? 0;
    res.status(200).json({
      data: enrollmentList,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("GET /enrollments error:", error);
    res.status(500).json({ error: "Failed to fetch enrollments" });
  }
});

router.post("/", requireRole("student", "admin"), async (req, res) => {
  try {
    const currentUser = req.user;
    if (!currentUser) {
      return res.status(401).json({ error: "Authentication required" });
    }

    const { classId } = req.body;
    const studentId =
      currentUser.role === "student" ? currentUser.id : req.body.studentId;

    if (!classId || !studentId) {
      return res
        .status(400)
        .json({ error: "classId and studentId are required" });
    }

    const [classRecord] = await db
      .select()
      .from(classes)
      .where(eq(classes.id, classId));

    if (!classRecord) return res.status(404).json({ error: "Class not found" });
    if (currentUser.role === "student" && classRecord.status !== "active") {
      return res
        .status(400)
        .json({ error: "This class is not open for enrollment" });
    }

    const [student] = await db
      .select()
      .from(user)
      .where(and(eq(user.id, studentId), eq(user.role, "student")));

    if (!student) return res.status(404).json({ error: "Student not found" });

    const [existingEnrollment] = await db
      .select({ id: enrollments.id })
      .from(enrollments)
      .where(
        and(
          eq(enrollments.classId, classId),
          eq(enrollments.studentId, studentId)
        )
      );

    if (existingEnrollment)
      return res
        .status(409)
        .json({ error: "Student already enrolled in class" });

    const [createdEnrollment] = await db
      .insert(enrollments)
      .values({ classId, studentId })
      .returning({ id: enrollments.id });

    if (!createdEnrollment)
      return res.status(500).json({ error: "Failed to create enrollment" });

    const enrollment = await getEnrollmentDetails(createdEnrollment.id);

    res.status(201).json({ data: enrollment });
  } catch (error) {
    console.error("POST /enrollments error:", error);
    res.status(500).json({ error: "Failed to create enrollment" });
  }
});

// Join class by invite code
router.post("/join", requireRole("student"), async (req, res) => {
  try {
    const currentUser = req.user;
    if (!currentUser) {
      return res.status(401).json({ error: "Authentication required" });
    }

    const { inviteCode: rawInviteCode } = req.body;
    const studentId = currentUser.id;
    const inviteCode =
      typeof rawInviteCode === "string" ? rawInviteCode.trim() : rawInviteCode;

    if (typeof inviteCode !== "string" || !inviteCode) {
      return res.status(400).json({ error: "inviteCode is required" });
    }

    const [classRecord] = await db
      .select()
      .from(classes)
      .where(eq(classes.inviteCode, inviteCode));

    if (!classRecord) return res.status(404).json({ error: "Class not found" });
    if (classRecord.status !== "active") {
      return res
        .status(400)
        .json({ error: "This class is not open for enrollment" });
    }

    const [student] = await db
      .select()
      .from(user)
      .where(and(eq(user.id, studentId), eq(user.role, "student")));

    if (!student) return res.status(404).json({ error: "Student not found" });

    const [existingEnrollment] = await db
      .select({ id: enrollments.id })
      .from(enrollments)
      .where(
        and(
          eq(enrollments.classId, classRecord.id),
          eq(enrollments.studentId, studentId)
        )
      );

    if (existingEnrollment)
      return res
        .status(409)
        .json({ error: "Student already enrolled in class" });

    const [createdEnrollment] = await db
      .insert(enrollments)
      .values({ classId: classRecord.id, studentId })
      .returning({ id: enrollments.id });

    if (!createdEnrollment)
      return res.status(500).json({ error: "Failed to join class" });

    const enrollment = await getEnrollmentDetails(createdEnrollment.id);

    res.status(201).json({ data: enrollment });
  } catch (error) {
    console.error("POST /enrollments/join error:", error);
    res.status(500).json({ error: "Failed to join class" });
  }
});

export default router;
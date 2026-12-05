import { PrismaClient, SchoolType, UserRole, TermName, Gender, JobTitle, GuardianRelationship, Weekday } from "@prisma/client";
import bcrypt from "bcrypt";
import {
  computeEvaluationAverage,
  computeOverallStatus,
  computeOverallAverage,
  computeStandardCompetitionRanking,
  resolveGradeBand,
  type DecidableScoreInput,
  type GradeBoundaryInput,
  type ResultStatus,
} from "../src/grades/grade-computation";

const prisma = new PrismaClient();
const BCRYPT_COST = 12;
const SEED_PASSWORD = "Passw0rd!";

function hash(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

interface StudentSeed {
  firstName: string;
  lastName: string;
  gender: Gender;
}

const SUNRISE_STUDENTS: StudentSeed[] = [
  { firstName: "Oluwaseun", lastName: "Adeyemi", gender: Gender.MALE },
  { firstName: "Chiamaka", lastName: "Okafor", gender: Gender.FEMALE },
  { firstName: "Ibrahim", lastName: "Mohammed", gender: Gender.MALE },
  { firstName: "Ngozi", lastName: "Eze", gender: Gender.FEMALE },
  { firstName: "Emeka", lastName: "Nwosu", gender: Gender.MALE },
  { firstName: "Aisha", lastName: "Bello", gender: Gender.FEMALE },
  { firstName: "Tunde", lastName: "Adebayo", gender: Gender.MALE },
  { firstName: "Blessing", lastName: "Okonkwo", gender: Gender.FEMALE },
  { firstName: "Yusuf", lastName: "Abdullahi", gender: Gender.MALE },
  { firstName: "Folake", lastName: "Ogunleye", gender: Gender.FEMALE },
  { firstName: "Chidi", lastName: "Okoro", gender: Gender.MALE },
  { firstName: "Amina", lastName: "Sani", gender: Gender.FEMALE },
  { firstName: "Segun", lastName: "Alabi", gender: Gender.MALE },
  { firstName: "Chioma", lastName: "Nnamdi", gender: Gender.FEMALE },
  { firstName: "Musa", lastName: "Garba", gender: Gender.MALE },
  { firstName: "Temitope", lastName: "Fashola", gender: Gender.FEMALE },
  { firstName: "Uche", lastName: "Obi", gender: Gender.MALE },
  { firstName: "Hauwa", lastName: "Usman", gender: Gender.FEMALE },
  { firstName: "Kayode", lastName: "Ojo", gender: Gender.MALE },
  { firstName: "Adaeze", lastName: "Chukwu", gender: Gender.FEMALE },
  { firstName: "Sani", lastName: "Yakubu", gender: Gender.MALE },
  { firstName: "Bimpe", lastName: "Adewale", gender: Gender.FEMALE },
  { firstName: "Chukwuemeka", lastName: "Eze", gender: Gender.MALE },
  { firstName: "Fatima", lastName: "Lawal", gender: Gender.FEMALE },
  { firstName: "Wale", lastName: "Akintola", gender: Gender.MALE },
];

const HILLCREST_STUDENTS: StudentSeed[] = [
  { firstName: "Chinedu", lastName: "Onyekwere", gender: Gender.MALE },
  { firstName: "Zainab", lastName: "Muhammad", gender: Gender.FEMALE },
  { firstName: "Femi", lastName: "Ogundipe", gender: Gender.MALE },
  { firstName: "Ijeoma", lastName: "Anyanwu", gender: Gender.FEMALE },
  { firstName: "Abdulrahman", lastName: "Sule", gender: Gender.MALE },
];

// Nigerian class sizes average 51, up to 101+ in some regions (North-West) —
// one large JSS 2 A class at Sunrise gives the frontend a realistic
// performance test bed from step 7 onward. See docs/DECISIONS.md.
const BULK_CLASS_SIZE = 100;
const BULK_CLASS_STARTING_SEQUENCE = 26; // continues after SUNRISE_STUDENTS' 1–25

const MALE_FIRST_NAMES = [
  "Adebayo", "Chukwuemeka", "Ibrahim", "Oluwadamilare", "Emeka", "Tunde", "Kunle", "Segun", "Yusuf", "Chidi",
  "Uche", "Kayode", "Sani", "Wale", "Femi", "Abdullahi", "Ikenna", "Damilola", "Habib", "Gbenga",
];
const FEMALE_FIRST_NAMES = [
  "Chiamaka", "Ngozi", "Aisha", "Blessing", "Folake", "Amina", "Chioma", "Temitope", "Hauwa", "Adaeze",
  "Bimpe", "Fatima", "Ifeoma", "Zainab", "Halima", "Yetunde", "Nkechi", "Rukayat", "Omolara", "Adaobi",
];
const SURNAMES = [
  "Okafor", "Mohammed", "Eze", "Nwosu", "Bello", "Adebayo", "Okonkwo", "Abdullahi", "Ogunleye", "Okoro",
  "Sani", "Alabi", "Nnamdi", "Garba", "Fashola", "Obi", "Usman", "Ojo", "Chukwu", "Yakubu",
  "Adewale", "Lawal", "Akintola", "Musa", "Danjuma",
];

function generateBulkClassStudents(count: number): StudentSeed[] {
  return Array.from({ length: count }, (_, i) => {
    const isMale = i % 2 === 0;
    const firstNames = isMale ? MALE_FIRST_NAMES : FEMALE_FIRST_NAMES;
    return {
      firstName: firstNames[i % firstNames.length],
      lastName: SURNAMES[(i + Math.floor(i / firstNames.length)) % SURNAMES.length],
      gender: isMale ? Gender.MALE : Gender.FEMALE,
    };
  });
}

const CLASS_LEVELS = [
  { name: "JSS 1", rank: 1 },
  { name: "JSS 2", rank: 2 },
  { name: "JSS 3", rank: 3 },
  { name: "SSS 1", rank: 4 },
  { name: "SSS 2", rank: 5 },
  { name: "SSS 3", rank: 6 },
];
const ARMS = ["A", "B"];
const ARM_KEYS = CLASS_LEVELS.flatMap((level) => ARMS.map((arm) => `${level.name}-${arm}`));

const CURRENT_SESSION_NAME = "2026/2027";

const JSS_LEVEL_NAMES = ["JSS 1", "JSS 2", "JSS 3"];
const SSS_LEVEL_NAMES = ["SSS 1", "SSS 2", "SSS 3"];

interface StaffSeed {
  email: string;
  firstName: string;
  lastName: string;
  jobTitle: JobTitle;
  qualification: string;
  phone: string;
}

// SPEC_V0.2.md §3: 8 teachers at Sunrise, including the pre-existing
// teacher@sunrise.test (kept first so its login/e2e usage is unchanged).
const SUNRISE_TEACHERS: StaffSeed[] = [
  { email: "teacher@sunrise.test", firstName: "Bola", lastName: "Ogundare", jobTitle: JobTitle.TEACHER, qualification: "B.Ed Mathematics", phone: "+2348030000001" },
  { email: "teacher2@sunrise.test", firstName: "Ngozi", lastName: "Chukwuma", jobTitle: JobTitle.TEACHER, qualification: "B.Sc Ed. English Language", phone: "+2348030000002" },
  { email: "teacher3@sunrise.test", firstName: "Ahmed", lastName: "Suleiman", jobTitle: JobTitle.TEACHER, qualification: "B.Sc Physics", phone: "+2348030000003" },
  { email: "teacher4@sunrise.test", firstName: "Ifeoma", lastName: "Anozie", jobTitle: JobTitle.TEACHER, qualification: "B.Sc Chemistry", phone: "+2348030000004" },
  { email: "teacher5@sunrise.test", firstName: "Tunde", lastName: "Bakare", jobTitle: JobTitle.TEACHER, qualification: "B.Sc Biology", phone: "+2348030000005" },
  { email: "teacher6@sunrise.test", firstName: "Halima", lastName: "Yusuf", jobTitle: JobTitle.TEACHER, qualification: "B.A Economics", phone: "+2348030000006" },
  { email: "teacher7@sunrise.test", firstName: "Emeka", lastName: "Obiora", jobTitle: JobTitle.TEACHER, qualification: "B.Ed Social Studies", phone: "+2348030000007" },
  { email: "teacher8@sunrise.test", firstName: "Grace", lastName: "Adeyinka", jobTitle: JobTitle.TEACHER, qualification: "B.A Religious Studies", phone: "+2348030000008" },
];

// SPEC_V0.2.md §3: 2 teachers at Hillcrest — enough for cross-tenant tests.
const HILLCREST_TEACHERS: StaffSeed[] = [
  { email: "teacher@hillcrest.test", firstName: "Peter", lastName: "Etim", jobTitle: JobTitle.TEACHER, qualification: "B.Sc Ed. Mathematics", phone: "+2348040000001" },
  { email: "teacher2@hillcrest.test", firstName: "Comfort", lastName: "Bassey", jobTitle: JobTitle.TEACHER, qualification: "B.A English Language", phone: "+2348040000002" },
];

interface SubjectSeed {
  name: string;
  code: string;
  levels: "ALL" | string[];
}

// SPEC_V0.2.md §3: the full subject list with "sensible level mappings" —
// Physics/Chemistry/Biology/Economics/Government/Literature are SSS-only;
// Basic Science/Social Studies/Business Studies are JSS-only (SSS splits
// Basic Science into the three sciences, and Business Studies into
// Economics/Government); everything else spans all six levels.
const SUNRISE_SUBJECTS: SubjectSeed[] = [
  { name: "Mathematics", code: "MTH", levels: "ALL" },
  { name: "English Language", code: "ENG", levels: "ALL" },
  { name: "Basic Science", code: "BSC", levels: JSS_LEVEL_NAMES },
  { name: "Civic Education", code: "CIV", levels: "ALL" },
  { name: "Social Studies", code: "SOS", levels: JSS_LEVEL_NAMES },
  { name: "Agricultural Science", code: "AGR", levels: "ALL" },
  { name: "Business Studies", code: "BUS", levels: JSS_LEVEL_NAMES },
  { name: "CRS", code: "CRS", levels: "ALL" },
  { name: "IRS", code: "IRS", levels: "ALL" },
  { name: "Physics", code: "PHY", levels: SSS_LEVEL_NAMES },
  { name: "Chemistry", code: "CHM", levels: SSS_LEVEL_NAMES },
  { name: "Biology", code: "BIO", levels: SSS_LEVEL_NAMES },
  { name: "Economics", code: "ECO", levels: SSS_LEVEL_NAMES },
  { name: "Government", code: "GOV", levels: SSS_LEVEL_NAMES },
  { name: "Literature", code: "LIT", levels: SSS_LEVEL_NAMES },
];

// SPEC_V0.2.md §3: 4 subjects at Hillcrest.
const HILLCREST_SUBJECTS: SubjectSeed[] = [
  { name: "Mathematics", code: "MTH", levels: "ALL" },
  { name: "English Language", code: "ENG", levels: "ALL" },
  { name: "Basic Science", code: "BSC", levels: JSS_LEVEL_NAMES },
  { name: "CRS", code: "CRS", levels: "ALL" },
];

function staffNumber(prefix: string, sequence: number): string {
  return `${prefix}/STF/${String(sequence).padStart(4, "0")}`;
}

async function seedStaffProfile(
  schoolId: string,
  userId: string,
  sequence: number,
  prefix: string,
  jobTitle: JobTitle,
  phone: string,
  qualification: string,
) {
  await prisma.staffProfile.upsert({
    where: { userId },
    update: {},
    create: { schoolId, userId, staffNumber: staffNumber(prefix, sequence), jobTitle, phone, qualification },
  });
}

async function seedStaffUser(schoolId: string, prefix: string, sequence: number, seed: StaffSeed, role: UserRole) {
  const user = await prisma.user.upsert({
    where: { schoolId_email: { schoolId, email: seed.email } },
    update: {},
    create: {
      schoolId,
      email: seed.email,
      passwordHash: await hash(SEED_PASSWORD),
      firstName: seed.firstName,
      lastName: seed.lastName,
      role,
    },
  });
  await seedStaffProfile(schoolId, user.id, sequence, prefix, seed.jobTitle, seed.phone, seed.qualification);
  return user;
}

// v0.10 step 1 review — re-running the seed must never change item ids
// (a dev session may already be pointing a browser tab or a test fixture
// at them). Idempotent on the schedule's unique key (school, term, class
// level, residency): if the schedule already exists, its items are left
// completely untouched — no delete, no upsert, nothing — rather than
// reconciling against the `items` argument on every run.
async function seedFeeSchedule(
  schoolId: string,
  termId: string,
  classLevelId: string,
  residency: "DAY" | "BOARDING",
  items: { name: string; amountKobo: number }[],
) {
  const existing = await prisma.feeSchedule.findUnique({
    where: { schoolId_termId_classLevelId_residency: { schoolId, termId, classLevelId, residency } },
  });
  if (existing) return existing;

  const schedule = await prisma.feeSchedule.create({ data: { schoolId, termId, classLevelId, residency } });
  await prisma.feeScheduleItem.createMany({
    data: items.map((item, index) => ({
      schoolId,
      scheduleId: schedule.id,
      name: item.name,
      amountKobo: item.amountKobo,
      position: index,
    })),
  });
  return schedule;
}

/** Creates every subject and its subject_class_levels mappings; returns subject name -> id. */
async function seedSubjects(
  schoolId: string,
  classLevelIdsByName: Record<string, string>,
  defs: SubjectSeed[],
): Promise<Record<string, string>> {
  const subjectIds: Record<string, string> = {};
  for (const def of defs) {
    const subject = await prisma.subject.upsert({
      where: { schoolId_name: { schoolId, name: def.name } },
      update: {},
      create: { schoolId, name: def.name, code: def.code },
    });
    subjectIds[def.name] = subject.id;

    const levelNames = def.levels === "ALL" ? Object.keys(classLevelIdsByName) : def.levels;
    for (const levelName of levelNames) {
      const classLevelId = classLevelIdsByName[levelName];
      if (!classLevelId) continue;
      await prisma.subjectClassLevel.upsert({
        where: { subjectId_classLevelId: { subjectId: subject.id, classLevelId } },
        update: {},
        create: { schoolId, subjectId: subject.id, classLevelId },
      });
    }
  }
  return subjectIds;
}

/** One class teacher per arm per session — cycles through the given teachers if there are more arms than teachers. */
async function seedClassTeacherAssignments(
  schoolId: string,
  sessionId: string,
  classArmIds: string[],
  teacherUserIds: string[],
) {
  for (let i = 0; i < classArmIds.length; i++) {
    const classArmId = classArmIds[i];
    const teacherUserId = teacherUserIds[i % teacherUserIds.length];
    await prisma.classTeacherAssignment.upsert({
      where: { classArmId_sessionId: { classArmId, sessionId } },
      update: {},
      create: { schoolId, classArmId, sessionId, teacherUserId },
    });
  }
}

async function seedSubjectTeacherAssignments(
  schoolId: string,
  sessionId: string,
  assignments: { subjectId: string; classArmId: string; teacherUserId: string }[],
) {
  for (const assignment of assignments) {
    await prisma.subjectTeacherAssignment.upsert({
      where: {
        subjectId_classArmId_sessionId: {
          subjectId: assignment.subjectId,
          classArmId: assignment.classArmId,
          sessionId,
        },
      },
      update: {},
      create: { schoolId, sessionId, ...assignment },
    });
  }
}

// v0.8.3 Item 4 rework (SPEC_V0.8.3_item4_rework.md §4) — a modest,
// multi-day repeating timetable, NOT a generated grid: just enough that
// the due-date picker's "disable non-teaching weekdays" feature is
// actually walkable (the dev DB previously had exactly one manually-
// created slot, and the seed script itself seeded none at all). Upserted
// on TimetableSlot's own unique constraint, idempotent across reseeds.
async function seedTimetableSlots(
  schoolId: string,
  sessionId: string,
  slots: { classArmId: string; dayOfWeek: Weekday; periodId: string; subjectId: string; teacherUserId: string }[],
) {
  for (const slot of slots) {
    await prisma.timetableSlot.upsert({
      where: {
        classArmId_dayOfWeek_periodId_sessionId: {
          classArmId: slot.classArmId,
          dayOfWeek: slot.dayOfWeek,
          periodId: slot.periodId,
          sessionId,
        },
      },
      update: {},
      create: { schoolId, sessionId, ...slot },
    });
  }
}

// SPEC_V0.3.md §3 / SPEC_V0.4.md §3: the WAEC 9-point grade boundaries, for
// both schools. Upserted on each school's natural unique key (schoolId+grade),
// so idempotent across reseeds.
//
// v0.7 step 1 (SPEC_V0.7.md §2/§5): the fixed CA1/CA2/Exam assessment
// components this function used to also seed are gone — AssessmentComponent
// is a dropped table (evaluations replace it entirely, see Evaluation /
// EvaluationScore below). Grade boundaries are independent of the scoring
// model and stay as-is.
const WAEC_GRADE_BOUNDARIES: { grade: string; minScore: number; maxScore: number; remark: string; sortOrder: number }[] = [
  { grade: "A1", minScore: 75, maxScore: 100, remark: "Excellent", sortOrder: 1 },
  { grade: "B2", minScore: 70, maxScore: 74, remark: "Very Good", sortOrder: 2 },
  { grade: "B3", minScore: 65, maxScore: 69, remark: "Good", sortOrder: 3 },
  { grade: "C4", minScore: 60, maxScore: 64, remark: "Credit", sortOrder: 4 },
  { grade: "C5", minScore: 55, maxScore: 59, remark: "Credit", sortOrder: 5 },
  { grade: "C6", minScore: 50, maxScore: 54, remark: "Credit", sortOrder: 6 },
  { grade: "D7", minScore: 45, maxScore: 49, remark: "Pass", sortOrder: 7 },
  { grade: "E8", minScore: 40, maxScore: 44, remark: "Pass", sortOrder: 8 },
  { grade: "F9", minScore: 0, maxScore: 39, remark: "Fail", sortOrder: 9 },
];

async function seedGradingScale(schoolId: string) {
  for (const boundary of WAEC_GRADE_BOUNDARIES) {
    await prisma.gradeBoundary.upsert({
      where: { schoolId_grade: { schoolId, grade: boundary.grade } },
      update: {},
      create: { schoolId, ...boundary },
    });
  }
  // Converge to exactly the WAEC set: a per-grade upsert alone never
  // removes a boundary outside it (e.g. a "Simple A-F" preset applied via
  // PUT /grade-boundaries during manual/UI testing), which leaves two grade
  // scales coexisting with overlapping ranges — an ambiguous grade-band
  // lookup for any score both cover.
  await prisma.gradeBoundary.deleteMany({
    where: { schoolId, grade: { notIn: WAEC_GRADE_BOUNDARIES.map((b) => b.grade) } },
  });
}

// SPEC_V0.2.md §3: give one seeded student a second guardian (mother) to
// exercise the multi-guardian path. Guardians/student_guardians have no
// natural unique key to upsert against (see docs/DECISIONS.md), so
// idempotency is checked explicitly: skip if this student already has 2+
// guardian links from a prior seed run.
async function seedSecondGuardian(schoolId: string, admissionNumber: string) {
  const student = await prisma.student.findFirst({ where: { schoolId, admissionNumber } });
  if (!student) return;

  const existingLinks = await prisma.studentGuardian.count({ where: { studentId: student.id } });
  if (existingLinks >= 2) return;

  const mother = await prisma.guardian.create({
    data: {
      schoolId,
      firstName: "Funmilayo",
      lastName: "Adeyemi",
      phone: "+2348090000001",
      email: "funmilayo.adeyemi@example.com",
    },
  });
  await prisma.studentGuardian.create({
    data: {
      schoolId,
      studentId: student.id,
      guardianId: mother.id,
      relationship: GuardianRelationship.MOTHER,
      isPrimary: false,
    },
  });
}

// v0.6 seed fixture (SPEC_V0.6.md §6 acceptance note): a guardian linked to
// MULTIPLE children — needed for the family-coding / child-switcher
// acceptance tests, and absent from the rest of this file (every other
// seeded student gets their own solo guardian via seedPrimaryGuardian).
// Self-contained (own admission-number range, own guardians/links) rather
// than reusing seedStudents/seedPrimaryGuardian, deliberately: SUN/2026/9xxx
// is well clear of both SUNRISE_STUDENTS' 1-25 and the JSS 2 A bulk
// roster's 26-125 (BULK_CLASS_STARTING_SEQUENCE + BULK_CLASS_SIZE), so
// nothing here can ever collide with either counter.
//
// Two families:
// - Balogun: two full siblings sharing a guardian, all same surname (the
//   plain shared-guardian case).
// - Nwokolo: also two siblings sharing a guardian, but the second child's
//   own surname (Adeyanju) differs from the guardian's (Nwokolo) —
//   SPEC_V0.6.md §2.2b's blended-family case: the family stem must still
//   be the GUARDIAN's surname, never a child's own.
//
// Idempotent: no-ops if the first fixture admission number already exists.
async function seedFamilyCodingFixtures(schoolId: string, sessionId: string, classArmId: string) {
  const existing = await prisma.student.findFirst({ where: { schoolId, admissionNumber: "SUN/2026/9001" } });
  if (existing) return;

  async function seedChild(
    admissionSuffix: string,
    child: { firstName: string; lastName: string; gender: Gender },
    guardianId: string,
    relationship: GuardianRelationship,
    ageYears: number,
  ) {
    const admissionNumber = `SUN/2026/${admissionSuffix}`;
    const student = await prisma.student.create({
      data: {
        schoolId,
        admissionNumber,
        firstName: child.firstName,
        lastName: child.lastName,
        gender: child.gender,
        dateOfBirth: new Date(Date.UTC(2026 - ageYears, 3, 12)),
        guardianName: `${child.lastName} Household`,
        guardianPhone: "+2348099990000",
        guardianEmail: null,
      },
    });
    await prisma.studentEnrollment.create({ data: { schoolId, studentId: student.id, classArmId, sessionId } });
    await prisma.studentGuardian.create({
      data: { schoolId, studentId: student.id, guardianId, relationship, isPrimary: true },
    });
  }

  const balogun = await prisma.guardian.create({
    data: { schoolId, firstName: "Grace", lastName: "Balogun", phone: "+2348099999001", email: "grace.balogun@example.com" },
  });
  await seedChild("9001", { firstName: "Kemi", lastName: "Balogun", gender: Gender.FEMALE }, balogun.id, GuardianRelationship.MOTHER, 12);
  await seedChild("9002", { firstName: "Tayo", lastName: "Balogun", gender: Gender.MALE }, balogun.id, GuardianRelationship.MOTHER, 11);

  const nwokolo = await prisma.guardian.create({
    data: { schoolId, firstName: "Peter", lastName: "Nwokolo", phone: "+2348099999002", email: "peter.nwokolo@example.com" },
  });
  await seedChild("9003", { firstName: "Ije", lastName: "Nwokolo", gender: Gender.FEMALE }, nwokolo.id, GuardianRelationship.FATHER, 13);
  await seedChild("9004", { firstName: "Dapo", lastName: "Adeyanju", gender: Gender.MALE }, nwokolo.id, GuardianRelationship.FATHER, 10);
}

async function seedSchoolAcademics(schoolId: string) {
  const session = await prisma.academicSession.upsert({
    where: { schoolId_name: { schoolId, name: CURRENT_SESSION_NAME } },
    update: {},
    create: {
      schoolId,
      name: CURRENT_SESSION_NAME,
      startsOn: new Date("2026-09-01"),
      endsOn: new Date("2027-07-31"),
      isCurrent: true,
    },
  });

  const terms = [
    { name: TermName.FIRST, startsOn: new Date("2026-09-01"), endsOn: new Date("2026-12-12"), isCurrent: true },
    { name: TermName.SECOND, startsOn: new Date("2027-01-05"), endsOn: new Date("2027-04-02"), isCurrent: false },
    { name: TermName.THIRD, startsOn: new Date("2027-04-20"), endsOn: new Date("2027-07-31"), isCurrent: false },
  ];
  const termIds: Record<string, string> = {};
  for (const term of terms) {
    const created = await prisma.term.upsert({
      where: { sessionId_name: { sessionId: session.id, name: term.name } },
      update: {},
      create: { schoolId, sessionId: session.id, ...term },
    });
    termIds[term.name] = created.id;
  }

  const arms: Record<string, string> = {};
  const classLevels: Record<string, string> = {};
  for (const level of CLASS_LEVELS) {
    const classLevel = await prisma.classLevel.upsert({
      where: { schoolId_name: { schoolId, name: level.name } },
      update: {},
      create: { schoolId, name: level.name, rank: level.rank },
    });
    classLevels[level.name] = classLevel.id;
    for (const armName of ARMS) {
      const arm = await prisma.classArm.upsert({
        where: { classLevelId_name: { classLevelId: classLevel.id, name: armName } },
        update: {},
        create: { schoolId, classLevelId: classLevel.id, name: armName },
      });
      arms[`${level.name}-${armName}`] = arm.id;
    }
  }

  return { sessionId: session.id, arms, classLevels, termIds };
}

// A from-scratch bootstrap (empty DB -> migrate -> seed) runs the v0.2
// guardian backfill migration against zero rows, since these students don't
// exist yet at migration time — so every seeded student needs its own
// primary guardian created here too, not just students that predate the
// migration. Idempotent (checked by isPrimary existing) since seed.ts is
// designed to be safely re-run.
async function seedPrimaryGuardian(
  schoolId: string,
  studentId: string,
  guardian: { firstName: string; lastName: string; phone: string; email: string },
) {
  const existingPrimary = await prisma.studentGuardian.findFirst({ where: { studentId, isPrimary: true } });
  if (existingPrimary) return;

  const created = await prisma.guardian.create({ data: { schoolId, ...guardian } });
  await prisma.studentGuardian.create({
    data: {
      schoolId,
      studentId,
      guardianId: created.id,
      relationship: GuardianRelationship.OTHER,
      isPrimary: true,
    },
  });
}

async function seedStudents(
  schoolId: string,
  admissionPrefix: string,
  sessionId: string,
  arms: Record<string, string>,
  students: StudentSeed[],
) {
  for (let i = 0; i < students.length; i++) {
    const student = students[i];
    const admissionNumber = `${admissionPrefix}/2026/${String(i + 1).padStart(4, "0")}`;
    const armKey = ARM_KEYS[i % ARM_KEYS.length];
    const classArmId = arms[armKey];
    const levelIndex = Math.floor((i % ARM_KEYS.length) / ARMS.length);
    const age = 11 + levelIndex;
    const dateOfBirth = new Date(Date.UTC(2026 - age, i % 12, 5 + (i % 20)));
    const guardianPhone = `+23480${String(10000000 + i).slice(-8)}`;
    const guardianEmail = `guardian.${student.firstName.toLowerCase()}.${student.lastName.toLowerCase()}@example.com`;

    const created = await prisma.student.upsert({
      where: { schoolId_admissionNumber: { schoolId, admissionNumber } },
      update: {},
      create: {
        schoolId,
        admissionNumber,
        firstName: student.firstName,
        lastName: student.lastName,
        gender: student.gender,
        dateOfBirth,
        guardianName: `${student.lastName} Household`,
        guardianPhone,
        guardianEmail,
      },
    });

    await prisma.studentEnrollment.upsert({
      where: { studentId_sessionId: { studentId: created.id, sessionId } },
      update: {},
      create: { schoolId, studentId: created.id, classArmId, sessionId },
    });

    // The family's REAL surname belongs in lastName — it's what
    // provisionFamily's surnameToStem() reads to build the portal
    // username stem (ADEYEMI, not HOUSEHOLD). firstName is just a
    // plausible placeholder so the account displays like a real parent.
    await seedPrimaryGuardian(schoolId, created.id, {
      firstName: "Guardian",
      lastName: student.lastName,
      phone: guardianPhone,
      email: guardianEmail,
    });
  }
}

async function seedBulkClassArm(
  schoolId: string,
  admissionPrefix: string,
  sessionId: string,
  classArmId: string,
  students: StudentSeed[],
  startingSequence: number,
) {
  for (let i = 0; i < students.length; i++) {
    const student = students[i];
    const sequence = startingSequence + i;
    const admissionNumber = `${admissionPrefix}/2026/${String(sequence).padStart(4, "0")}`;
    const age = 12 + (i % 2);
    const dateOfBirth = new Date(Date.UTC(2026 - age, i % 12, 5 + (i % 20)));
    const guardianPhone = `+23481${String(20000000 + sequence).slice(-8)}`;
    const guardianEmail = `guardian.${student.firstName.toLowerCase()}.${student.lastName.toLowerCase()}.${sequence}@example.com`;

    const created = await prisma.student.upsert({
      where: { schoolId_admissionNumber: { schoolId, admissionNumber } },
      update: {},
      create: {
        schoolId,
        admissionNumber,
        firstName: student.firstName,
        lastName: student.lastName,
        gender: student.gender,
        dateOfBirth,
        guardianName: `${student.lastName} Household`,
        guardianPhone,
        guardianEmail,
      },
    });

    await prisma.studentEnrollment.upsert({
      where: { studentId_sessionId: { studentId: created.id, sessionId } },
      update: {},
      create: { schoolId, studentId: created.id, classArmId, sessionId },
    });

    // Same fix as seedStudents above: lastName carries the real family
    // surname (what surnameToStem() reads); firstName is just a
    // plausible placeholder.
    await seedPrimaryGuardian(schoolId, created.id, {
      firstName: "Guardian",
      lastName: student.lastName,
      phone: guardianPhone,
      email: guardianEmail,
    });
  }
}

// Deterministic pseudo-random in [0,1) from an integer seed (sin-hash trick)
// — NOT Math.random(). Scores must be stable across reseeds so the "prove
// it" numbers in docs/DECISIONS.md and manual verification stay correct.
function pseudoRandom(seed: number): number {
  const x = Math.sin(seed) * 43758.5453123;
  return x - Math.floor(x);
}

// Gives each student a consistent per-subject "ability" (45%-90% of max,
// stable across all three components) plus small per-component noise
// (+/-10%), so scores/ranks/positions form a realistic, reproducible
// distribution instead of flat or fully random numbers.
function deterministicScore(studentIndex: number, componentIndex: number, subjectIndex: number, maxScore: number): number {
  const abilitySeed = studentIndex * 3 + subjectIndex * 97 + 11;
  const noiseSeed = studentIndex * 7 + componentIndex * 13 + subjectIndex * 31 + 1;
  const ability = 0.45 + pseudoRandom(abilitySeed) * 0.45;
  const noise = (pseudoRandom(noiseSeed) - 0.5) * 0.2;
  const percent = Math.min(1, Math.max(0.15, ability + noise));
  return Math.round(percent * maxScore);
}

// SPEC_V0.7.md §2/§5: three demo continuous-assessment evaluations per
// subject — plain, equally-weighted, native /100 (Q1) — replacing the old
// fixed CA1/CA2/Exam weighted model. Named distinctly from the separate
// Exam track (Track B) so demo data never conflates the two.
const CONTINUOUS_EVALUATIONS: { name: string }[] = [{ name: "CA 1" }, { name: "CA 2" }, { name: "CA 3" }];

// Seeds three CA evaluations (creating them if they don't already exist)
// and their EvaluationScore rows for every enrolled student in a class arm
// for one subject, then computes and stores each student's
// term_subject_result. `publish` simulates the director/owner publish
// action (SPEC_V0.4.md §2 POST /grades/publish) — there's no HTTP surface
// for the recompute/publish cascade yet, so the seed writes the resulting
// state directly (score entry itself does go through the real endpoint
// pattern's data shape via EvaluationScore, per SPEC_V0.7.md step 1).
async function seedSubjectGrades(params: {
  schoolId: string;
  sessionId: string;
  termId: string;
  classArmId: string;
  subjectId: string;
  subjectIndex: number;
  boundaries: GradeBoundaryInput[];
  enteredByUserId: string;
  publish: boolean;
  // SPEC_V0.5.md §2.1 — indices are positions in this call's own
  // studentId-ordered enrollment list (below), not SUNRISE_STUDENTS array
  // positions; evaluationIndex is a position in CONTINUOUS_EVALUATIONS.
  // Marks that student ABSENT for that evaluation instead of giving them a
  // deterministic score.
  absentStudentEvaluations?: Array<{ studentIndex: number; evaluationIndex: number }>;
}): Promise<string[]> {
  const {
    schoolId,
    sessionId,
    termId,
    classArmId,
    subjectId,
    subjectIndex,
    boundaries,
    enteredByUserId,
    publish,
    absentStudentEvaluations = [],
  } = params;

  // v0.7.4 step 1 (SPEC_V0.7.4.md §2 Q1) — publish is now per-evaluation;
  // a subject's term_subject_result.status is DERIVED from its
  // evaluations' own status. This seed writes term_subject_results
  // directly (bypassing the real publish endpoint, per this function's
  // own doc comment above), so it must ALSO set each evaluation's own
  // status/publishedAt to match `publish` — otherwise demo data marked
  // "PUBLISHED" at the subject level would have evaluations that are
  // still DRAFT underneath, an inconsistent state the real app can never
  // produce (evaluation.status now gates both the score-entry write-lock
  // and whether a score counts toward the total at all).
  const evaluationIds: string[] = [];
  const evaluationStatusData = publish ? { status: "PUBLISHED" as const, publishedAt: new Date() } : {};
  for (const evaluationDef of CONTINUOUS_EVALUATIONS) {
    const existing = await prisma.evaluation.findFirst({
      where: { schoolId, classArmId, subjectId, termId, name: evaluationDef.name, deletedAt: null },
    });
    const evaluation = existing
      ? await prisma.evaluation.update({ where: { id: existing.id }, data: evaluationStatusData })
      : await prisma.evaluation.create({
          data: {
            schoolId,
            classArmId,
            subjectId,
            sessionId,
            termId,
            name: evaluationDef.name,
            description: `Continuous assessment: ${evaluationDef.name}`,
            createdBy: enteredByUserId,
            ...evaluationStatusData,
          },
        });
    evaluationIds.push(evaluation.id);
  }

  const enrollments = await prisma.studentEnrollment.findMany({
    where: { schoolId, classArmId, sessionId },
    orderBy: { studentId: "asc" },
  });
  const studentIds = enrollments.map((e) => e.studentId);
  const absentSet = new Set(absentStudentEvaluations.map((a) => `${a.studentIndex}:${a.evaluationIndex}`));

  for (let i = 0; i < studentIds.length; i++) {
    const studentId = studentIds[i];
    for (let e = 0; e < evaluationIds.length; e++) {
      const isAbsent = absentSet.has(`${i}:${e}`);
      const rawScore = isAbsent ? null : deterministicScore(i, e, subjectIndex, 100);
      await prisma.evaluationScore.upsert({
        where: { evaluationId_studentId: { evaluationId: evaluationIds[e], studentId } },
        update: { rawScore, isAbsent, enteredBy: enteredByUserId, enteredAt: new Date() },
        create: { evaluationId: evaluationIds[e], studentId, rawScore, isAbsent, enteredBy: enteredByUserId, enteredAt: new Date() },
      });
    }
  }

  const allScores = await prisma.evaluationScore.findMany({
    where: { evaluationId: { in: evaluationIds }, studentId: { in: studentIds } },
  });
  const scoresByStudent = new Map<string, typeof allScores>();
  for (const score of allScores) {
    const arr = scoresByStudent.get(score.studentId) ?? [];
    arr.push(score);
    scoresByStudent.set(score.studentId, arr);
  }

  const totals = new Map<string, number>();
  for (const studentId of studentIds) {
    const scoreInputs: DecidableScoreInput[] = (scoresByStudent.get(studentId) ?? []).map((s) => ({
      rawScore: s.rawScore === null ? null : Number(s.rawScore),
      isAbsent: s.isAbsent,
    }));
    totals.set(studentId, computeEvaluationAverage(scoreInputs));
  }

  let positions: Map<string, number> | null = null;
  if (publish) {
    const ranking = computeStandardCompetitionRanking(studentIds, (id) => totals.get(id)!);
    positions = new Map(ranking.map((r) => [r.item, r.position]));
  }

  for (const studentId of studentIds) {
    const total = totals.get(studentId)!;
    const autoGrade = resolveGradeBand(total, boundaries);
    const status: ResultStatus = publish ? "PUBLISHED" : "DRAFT";
    const data = {
      schoolId,
      classArmId,
      totalScore: total,
      autoGrade,
      finalGrade: autoGrade,
      subjectPosition: positions?.get(studentId) ?? null,
      status,
      publishedAt: publish ? new Date() : null,
    };
    await prisma.termSubjectResult.upsert({
      where: { studentId_subjectId_termId_sessionId: { studentId, subjectId, termId, sessionId } },
      update: data,
      create: { ...data, studentId, subjectId, sessionId, termId },
    });
  }

  return studentIds;
}

// Computes and stores each student's term_overall_result from whatever
// term_subject_results already exist for them this term — status and
// overall positions derive automatically from the subject statuses
// (SPEC_V0.4.md §1: "publishes when all its subject results are
// published"), no separate publish flag needed here.
async function seedOverallResults(params: {
  schoolId: string;
  sessionId: string;
  termId: string;
  classArmId: string;
  studentIds: string[];
  boundaries: GradeBoundaryInput[];
}) {
  const { schoolId, sessionId, termId, classArmId, studentIds, boundaries } = params;
  if (studentIds.length === 0) return;

  const allResults = await prisma.termSubjectResult.findMany({
    where: { studentId: { in: studentIds }, termId, sessionId },
  });
  const byStudent = new Map<string, typeof allResults>();
  for (const result of allResults) {
    const arr = byStudent.get(result.studentId) ?? [];
    arr.push(result);
    byStudent.set(result.studentId, arr);
  }

  const averages = new Map<string, number>();
  const statuses = new Map<string, "DRAFT" | "PENDING_APPROVAL" | "PUBLISHED">();
  for (const studentId of studentIds) {
    const results = byStudent.get(studentId) ?? [];
    averages.set(studentId, computeOverallAverage(results.map((r) => Number(r.totalScore))));
    statuses.set(studentId, computeOverallStatus(results.map((r) => r.status)));
  }

  const allPublished = studentIds.every((id) => statuses.get(id) === "PUBLISHED");
  let positions: Map<string, number> | null = null;
  if (allPublished) {
    const ranking = computeStandardCompetitionRanking(studentIds, (id) => averages.get(id)!);
    positions = new Map(ranking.map((r) => [r.item, r.position]));
  }

  for (const studentId of studentIds) {
    const results = byStudent.get(studentId) ?? [];
    const avg = averages.get(studentId)!;
    const avgGrade = resolveGradeBand(avg, boundaries);
    const data = {
      schoolId,
      classArmId,
      averageScore: avg,
      averageGrade: avgGrade,
      subjectsCount: results.length,
      overallPosition: positions?.get(studentId) ?? null,
      status: statuses.get(studentId)!,
    };
    await prisma.termOverallResult.upsert({
      where: { studentId_termId_sessionId: { studentId, termId, sessionId } },
      update: data,
      create: { ...data, studentId, sessionId, termId },
    });
  }
}

async function main() {
  const platform = await prisma.school.upsert({
    where: { slug: "platform" },
    update: {},
    create: {
      name: "ScholaMetric Platform",
      slug: "platform",
      type: SchoolType.COMBINED,
      status: "ACTIVE",
    },
  });
  await prisma.user.upsert({
    where: { schoolId_email: { schoolId: platform.id, email: "super@scholametric.test" } },
    update: {},
    create: {
      schoolId: platform.id,
      email: "super@scholametric.test",
      passwordHash: await hash(SEED_PASSWORD),
      firstName: "Super",
      lastName: "Admin",
      role: UserRole.SUPER_ADMIN,
    },
  });

  const sunrise = await prisma.school.upsert({
    where: { slug: "sunrise" },
    // v0.10 step 1 (SPEC_V0.10.md §4) — `update` forces this on even for
    // a DB that already has this row from before this version, same
    // re-runnable-seed convention as everything else here.
    update: { hasBoarding: true },
    create: {
      name: "Sunrise College",
      slug: "sunrise",
      type: SchoolType.SECONDARY,
      status: "ACTIVE",
      hasBoarding: true,
    },
  });
  const sunriseAdmin = await prisma.user.upsert({
    where: { schoolId_email: { schoolId: sunrise.id, email: "admin@sunrise.test" } },
    update: {},
    create: {
      schoolId: sunrise.id,
      email: "admin@sunrise.test",
      passwordHash: await hash(SEED_PASSWORD),
      firstName: "Adaobi",
      lastName: "Nwachukwu",
      role: UserRole.SCHOOL_ADMIN,
    },
  });
  const sunriseAcademics = await seedSchoolAcademics(sunrise.id);
  await seedStudents(sunrise.id, "SUN", sunriseAcademics.sessionId, sunriseAcademics.arms, SUNRISE_STUDENTS);
  await seedBulkClassArm(
    sunrise.id,
    "SUN",
    sunriseAcademics.sessionId,
    sunriseAcademics.arms["JSS 2-A"],
    generateBulkClassStudents(BULK_CLASS_SIZE),
    BULK_CLASS_STARTING_SEQUENCE,
  );
  await seedFamilyCodingFixtures(sunrise.id, sunriseAcademics.sessionId, sunriseAcademics.arms["JSS 1-B"]);

  // SPEC_V0.2.md §3 — proprietor, Adaobi's PRINCIPAL profile (she stays
  // SCHOOL_ADMIN — title is organizational, not a permission level), 8
  // teachers, subjects + level mappings, a class teacher on every arm,
  // subject teachers covering JSS 1-2, and a second guardian.
  const sunriseProprietor = await prisma.user.upsert({
    where: { schoolId_email: { schoolId: sunrise.id, email: "proprietor@sunrise.test" } },
    update: {},
    create: {
      schoolId: sunrise.id,
      email: "proprietor@sunrise.test",
      passwordHash: await hash(SEED_PASSWORD),
      firstName: "Olumide",
      lastName: "Adebanjo",
      role: UserRole.PROPRIETOR,
    },
  });
  await seedStaffProfile(
    sunrise.id,
    sunriseProprietor.id,
    1,
    "SUN",
    JobTitle.DIRECTOR_PROPRIETOR,
    "+2348020000001",
    "B.Sc Business Administration",
  );
  await seedStaffProfile(
    sunrise.id,
    sunriseAdmin.id,
    2,
    "SUN",
    JobTitle.PRINCIPAL,
    "+2348020000002",
    "M.Ed Educational Administration",
  );

  const sunriseTeacherUserIds: string[] = [];
  for (let i = 0; i < SUNRISE_TEACHERS.length; i++) {
    const teacherUser = await seedStaffUser(sunrise.id, "SUN", 3 + i, SUNRISE_TEACHERS[i], UserRole.TEACHER);
    sunriseTeacherUserIds.push(teacherUser.id);
  }

  // v0.10 step 1 (SPEC_V0.10.md §2/§4) — the Bursar login the walk uses,
  // a few boarders among the already-seeded students, and a day + a
  // boarding fee schedule for the current term so the walk has something
  // real to generate charges from in Step 2.
  await seedStaffUser(
    sunrise.id,
    "SUN",
    3 + SUNRISE_TEACHERS.length,
    { email: "bursar@sunrise.test", firstName: "Chidi", lastName: "Eze", jobTitle: JobTitle.BURSAR, qualification: "B.Sc Accounting", phone: "+2348030000009" },
    UserRole.BURSAR,
  );

  // v0.10 step 1 review — these three are the first three entries of
  // SUNRISE_STUDENTS (Oluwaseun Adeyemi, Chiamaka Okafor, Ibrahim
  // Mohammed): seedStudents() generates admission numbers deterministically
  // as `${prefix}/2026/${index+1, zero-padded to 4 digits}`, so these exist
  // as long as that array has at least 3 entries (it has 25). Still fails
  // loudly rather than assuming that holds forever.
  const SUNRISE_BOARDING_ADMISSION_NUMBERS = ["SUN/2026/0001", "SUN/2026/0002", "SUN/2026/0003"];
  const boardingUpdate = await prisma.student.updateMany({
    where: { schoolId: sunrise.id, admissionNumber: { in: SUNRISE_BOARDING_ADMISSION_NUMBERS } },
    data: { residency: "BOARDING" },
  });
  if (boardingUpdate.count !== SUNRISE_BOARDING_ADMISSION_NUMBERS.length) {
    throw new Error(
      `Expected to mark ${SUNRISE_BOARDING_ADMISSION_NUMBERS.length} Sunrise students as BOARDING (${SUNRISE_BOARDING_ADMISSION_NUMBERS.join(", ")}), but only matched ${boardingUpdate.count}. SUNRISE_STUDENTS may have changed — fix the admission numbers above before re-running.`,
    );
  }

  await seedFeeSchedule(sunrise.id, sunriseAcademics.termIds[TermName.FIRST], sunriseAcademics.classLevels["JSS 1"], "DAY", [
    { name: "Tuition", amountKobo: 15_000_00 },
    { name: "PTA levy", amountKobo: 500_00 },
    { name: "Books", amountKobo: 1_000_00 },
  ]);
  await seedFeeSchedule(sunrise.id, sunriseAcademics.termIds[TermName.FIRST], sunriseAcademics.classLevels["JSS 1"], "BOARDING", [
    { name: "Tuition", amountKobo: 15_000_00 },
    { name: "Boarding", amountKobo: 25_000_00 },
    { name: "PTA levy", amountKobo: 500_00 },
    { name: "Books", amountKobo: 1_000_00 },
  ]);

  const sunriseSubjectIds = await seedSubjects(sunrise.id, sunriseAcademics.classLevels, SUNRISE_SUBJECTS);

  await seedClassTeacherAssignments(
    sunrise.id,
    sunriseAcademics.sessionId,
    ARM_KEYS.map((key) => sunriseAcademics.arms[key]),
    sunriseTeacherUserIds,
  );

  const jss1And2ArmKeys = ["JSS 1-A", "JSS 1-B", "JSS 2-A", "JSS 2-B"];
  await seedSubjectTeacherAssignments(
    sunrise.id,
    sunriseAcademics.sessionId,
    jss1And2ArmKeys.flatMap((armKey) => [
      { subjectId: sunriseSubjectIds["Mathematics"], classArmId: sunriseAcademics.arms[armKey], teacherUserId: sunriseTeacherUserIds[0] },
      { subjectId: sunriseSubjectIds["English Language"], classArmId: sunriseAcademics.arms[armKey], teacherUserId: sunriseTeacherUserIds[1] },
    ]),
  );

  // v0.8.3 Item 4 rework (SPEC_V0.8.3_item4_rework.md §4) — a modest,
  // multi-day repeating timetable for JSS 1-A so the due-date picker's
  // "disable non-teaching weekdays" feature is walkable: Bola teaches
  // Mathematics Mon/Tue/Thu/Fri; the English teacher teaches English
  // Language Mon/Wed — deliberately different, overlapping-but-distinct
  // days, so a walk visibly shows the picker enabling different weekdays
  // per teacher+subject. Wednesday/Saturday/Sunday are left genuinely
  // non-teaching for Bola specifically (used by the rule's own e2e
  // negative test). Not a generated grid — these two periods/six slots
  // are the whole of it.
  // Times deliberately late afternoon (16:00+), not a realistic first-period
  // slot: these Period rows are permanent (seed.ts runs against the e2e
  // test DB too, per global-setup.ts), and every morning/midday slot up to
  // 15:45 is already used by some e2e file's own scratch Period fixture
  // (calendar/timetable-slots/timetable-views/timetable-coverage/
  // teacher-absences specs) — colliding with any of those trips the
  // period-overlap guard. 16:00+ is confirmed clear across all of them.
  const period1 = await prisma.period.upsert({
    where: { schoolId_name: { schoolId: sunrise.id, name: "Period 1" } },
    update: {},
    create: { schoolId: sunrise.id, name: "Period 1", startsAt: "16:00", endsAt: "16:45", sortOrder: 1 },
  });
  const period2 = await prisma.period.upsert({
    where: { schoolId_name: { schoolId: sunrise.id, name: "Period 2" } },
    update: {},
    create: { schoolId: sunrise.id, name: "Period 2", startsAt: "16:45", endsAt: "17:30", sortOrder: 2 },
  });
  const jss1AArmId = sunriseAcademics.arms["JSS 1-A"];
  await seedTimetableSlots(sunrise.id, sunriseAcademics.sessionId, [
    ...[Weekday.MONDAY, Weekday.TUESDAY, Weekday.THURSDAY, Weekday.FRIDAY].map((dayOfWeek) => ({
      classArmId: jss1AArmId,
      dayOfWeek,
      periodId: period1.id,
      subjectId: sunriseSubjectIds["Mathematics"],
      teacherUserId: sunriseTeacherUserIds[0],
    })),
    { classArmId: jss1AArmId, dayOfWeek: Weekday.MONDAY, periodId: period2.id, subjectId: sunriseSubjectIds["English Language"], teacherUserId: sunriseTeacherUserIds[1] },
    { classArmId: jss1AArmId, dayOfWeek: Weekday.WEDNESDAY, periodId: period1.id, subjectId: sunriseSubjectIds["English Language"], teacherUserId: sunriseTeacherUserIds[1] },
  ]);

  await seedSecondGuardian(sunrise.id, "SUN/2026/0001");
  await seedGradingScale(sunrise.id);

  const sunriseBoundaries = await prisma.gradeBoundary.findMany({
    where: { schoolId: sunrise.id },
    orderBy: { sortOrder: "asc" },
  });
  const sunriseFirstTermId = sunriseAcademics.termIds[TermName.FIRST];

  // SPEC_V0.4.md §3 / SPEC_V0.7.md §2: realistic First Term scores for
  // Mathematics + English across JSS 1 A and the ~100-student JSS 2 A. JSS 1
  // A Mathematics is left DRAFT (not yet published) and English PUBLISHED —
  // both states demoable from seed, per spec. JSS 2 A publishes both, so its
  // overall results and positions are also exercised end to end.
  for (const armKey of ["JSS 1-A", "JSS 2-A"]) {
    const classArmId = sunriseAcademics.arms[armKey];
    const publishMath = armKey !== "JSS 1-A";

    const mathStudentIds = await seedSubjectGrades({
      schoolId: sunrise.id,
      sessionId: sunriseAcademics.sessionId,
      termId: sunriseFirstTermId,
      classArmId,
      subjectId: sunriseSubjectIds["Mathematics"],
      subjectIndex: 0,
      boundaries: sunriseBoundaries,
      enteredByUserId: sunriseTeacherUserIds[0],
      publish: publishMath,
    });
    await seedSubjectGrades({
      schoolId: sunrise.id,
      sessionId: sunriseAcademics.sessionId,
      termId: sunriseFirstTermId,
      classArmId,
      subjectId: sunriseSubjectIds["English Language"],
      subjectIndex: 1,
      boundaries: sunriseBoundaries,
      enteredByUserId: sunriseTeacherUserIds[1],
      publish: true,
    });

    await seedOverallResults({
      schoolId: sunrise.id,
      sessionId: sunriseAcademics.sessionId,
      termId: sunriseFirstTermId,
      classArmId,
      studentIds: mathStudentIds,
      boundaries: sunriseBoundaries,
    });
  }

  // SPEC_V0.5.md §2.1/§2.3 — a fresh Second Term slice, deliberately not
  // touching First Term's already-reviewed v0.4 baseline (docs/DECISIONS.md).
  // JSS 2 A Mathematics (the ~100-student bulk arm, term-scoped so First
  // Term's data is untouched): 3 students marked absent across 3 different
  // evaluations, then the term closed by the principal, then one
  // fully-resolved unlock -> edit -> relock round trip.
  const sunriseSecondTermId = sunriseAcademics.termIds[TermName.SECOND];
  const jss2AArmId = sunriseAcademics.arms["JSS 2-A"];

  const secondTermMathStudentIds = await seedSubjectGrades({
    schoolId: sunrise.id,
    sessionId: sunriseAcademics.sessionId,
    termId: sunriseSecondTermId,
    classArmId: jss2AArmId,
    subjectId: sunriseSubjectIds["Mathematics"],
    subjectIndex: 0,
    boundaries: sunriseBoundaries,
    enteredByUserId: sunriseTeacherUserIds[0],
    publish: true,
    absentStudentEvaluations: [
      { studentIndex: 3, evaluationIndex: 0 },
      { studentIndex: 47, evaluationIndex: 1 },
      { studentIndex: 91, evaluationIndex: 2 },
    ],
  });

  const jss2ASecondTermMathCa1 = await prisma.evaluation.findFirstOrThrow({
    where: {
      schoolId: sunrise.id,
      classArmId: jss2AArmId,
      subjectId: sunriseSubjectIds["Mathematics"],
      termId: sunriseSecondTermId,
      name: "CA 1",
      deletedAt: null,
    },
  });

  // Principal closes Second Term (SPEC_V0.5.md §2.3) — read-only from here;
  // editing requires the unlock flow below. Fixed timestamp, not `new
  // Date()` — stable across reseeds, same reproducibility principle as
  // deterministicScore above.
  await prisma.term.update({
    where: { id: sunriseSecondTermId },
    data: { closedAt: new Date("2027-01-18T08:00:00Z"), closedBy: sunriseAdmin.id },
  });

  // A fully-resolved unlock -> edit -> relock round trip for JSS 2 A
  // Mathematics, demoable from seed for step 3's term-lifecycle UI. The
  // "edit" corrects one student's CA 1 score directly (no HTTP surface yet
  // for the recompute cascade — same seed-writes-state-directly pattern as
  // seedSubjectGrades / seedOverallResults) and its term_subject_result
  // total is recomputed to match, mirroring "an edit recomputes
  // total/grade/position and re-publishes the corrected number"
  // (SPEC_V0.5.md §2.3).
  const unlockedAt = new Date("2027-01-20T09:00:00Z");
  const relockedAt = new Date("2027-01-20T09:20:00Z");
  const correctedStudentId = secondTermMathStudentIds[10];
  await prisma.evaluationScore.update({
    where: { evaluationId_studentId: { evaluationId: jss2ASecondTermMathCa1.id, studentId: correctedStudentId } },
    data: { rawScore: 19, isAbsent: false, enteredBy: sunriseTeacherUserIds[0], enteredAt: unlockedAt },
  });
  const secondTermMathEvaluationIds = (
    await prisma.evaluation.findMany({
      where: {
        schoolId: sunrise.id,
        classArmId: jss2AArmId,
        subjectId: sunriseSubjectIds["Mathematics"],
        termId: sunriseSecondTermId,
        deletedAt: null,
      },
      select: { id: true },
    })
  ).map((e) => e.id);
  const correctedScores = await prisma.evaluationScore.findMany({
    where: { evaluationId: { in: secondTermMathEvaluationIds }, studentId: correctedStudentId },
  });
  const correctedScoreInputs: DecidableScoreInput[] = correctedScores.map((s) => ({
    rawScore: s.rawScore === null ? null : Number(s.rawScore),
    isAbsent: s.isAbsent,
  }));
  const correctedTotal = computeEvaluationAverage(correctedScoreInputs);
  const correctedGrade = resolveGradeBand(correctedTotal, sunriseBoundaries);
  await prisma.termSubjectResult.update({
    where: {
      studentId_subjectId_termId_sessionId: {
        studentId: correctedStudentId,
        subjectId: sunriseSubjectIds["Mathematics"],
        termId: sunriseSecondTermId,
        sessionId: sunriseAcademics.sessionId,
      },
    },
    data: { totalScore: correctedTotal, autoGrade: correctedGrade, finalGrade: correctedGrade },
  });

  // The active-unlock partial-unique index (term_unlocks_active_unique)
  // only guards ACTIVE (relocked_at IS NULL) rows — this one is already
  // resolved, so a plain upsert-by-uniqueness isn't available; check first
  // so reseeding doesn't pile up duplicate resolved rows.
  const existingUnlock = await prisma.termUnlock.findFirst({
    where: { termId: sunriseSecondTermId, classArmId: jss2AArmId, subjectId: sunriseSubjectIds["Mathematics"] },
  });
  if (!existingUnlock) {
    await prisma.termUnlock.create({
      data: {
        schoolId: sunrise.id,
        termId: sunriseSecondTermId,
        classArmId: jss2AArmId,
        subjectId: sunriseSubjectIds["Mathematics"],
        reason: "Parent flagged a CA 1 transcription error at the term review meeting",
        unlockedBy: sunriseAdmin.id,
        unlockedAt,
        relockedBy: sunriseAdmin.id,
        relockedAt,
      },
    });
  }

  await seedOverallResults({
    schoolId: sunrise.id,
    sessionId: sunriseAcademics.sessionId,
    termId: sunriseSecondTermId,
    classArmId: jss2AArmId,
    studentIds: secondTermMathStudentIds,
    boundaries: sunriseBoundaries,
  });

  // SPEC_V0.3.md §3: a teacher forced through change-password on first
  // login — seeded separately from SUNRISE_TEACHERS (not added to that
  // array) so it never enters the class-teacher/subject-teacher
  // assignment cycling above; it exists purely to exercise the
  // must_change_password flow, no assignments needed. Staff number 99
  // (not the next sequential slot) deliberately, to never collide with
  // real staff numbers or with prior manual-testing residue in a
  // long-lived dev database (staff_profiles has a real UNIQUE(school_id,
  // staff_number) constraint — confirmed the hard way).
  const sunriseNewTeacher = await seedStaffUser(
    sunrise.id,
    "SUN",
    99,
    {
      email: "newteacher@sunrise.test",
      firstName: "New",
      lastName: "Teacher",
      jobTitle: JobTitle.TEACHER,
      qualification: "B.Ed",
      phone: "+2348030000099",
    },
    UserRole.TEACHER,
  );
  await prisma.user.update({ where: { id: sunriseNewTeacher.id }, data: { mustChangePassword: true } });

  const hillcrest = await prisma.school.upsert({
    where: { slug: "hillcrest" },
    update: {},
    create: {
      name: "Hillcrest Academy",
      slug: "hillcrest",
      type: SchoolType.SECONDARY,
      status: "ACTIVE",
    },
  });
  const hillcrestAdmin = await prisma.user.upsert({
    where: { schoolId_email: { schoolId: hillcrest.id, email: "admin@hillcrest.test" } },
    update: {},
    create: {
      schoolId: hillcrest.id,
      email: "admin@hillcrest.test",
      passwordHash: await hash(SEED_PASSWORD),
      firstName: "Grace",
      lastName: "Effiong",
      role: UserRole.SCHOOL_ADMIN,
    },
  });
  const hillcrestAcademics = await seedSchoolAcademics(hillcrest.id);
  await seedStudents(hillcrest.id, "HIL", hillcrestAcademics.sessionId, hillcrestAcademics.arms, HILLCREST_STUDENTS);

  await seedStaffProfile(
    hillcrest.id,
    hillcrestAdmin.id,
    1,
    "HIL",
    JobTitle.PRINCIPAL,
    "+2348050000001",
    "M.Ed Educational Administration",
  );

  const hillcrestTeacherUserIds: string[] = [];
  for (let i = 0; i < HILLCREST_TEACHERS.length; i++) {
    const teacherUser = await seedStaffUser(hillcrest.id, "HIL", 2 + i, HILLCREST_TEACHERS[i], UserRole.TEACHER);
    hillcrestTeacherUserIds.push(teacherUser.id);
  }

  const hillcrestSubjectIds = await seedSubjects(hillcrest.id, hillcrestAcademics.classLevels, HILLCREST_SUBJECTS);

  // One class-teacher assignment — enough for cross-tenant tests.
  await seedClassTeacherAssignments(
    hillcrest.id,
    hillcrestAcademics.sessionId,
    [hillcrestAcademics.arms["JSS 1-A"]],
    [hillcrestTeacherUserIds[0]],
  );

  await seedGradingScale(hillcrest.id);

  // SPEC_V0.4.md §3: a smaller slice — one subject, one class — so
  // cross-tenant grade tests have real data to assert 404 against.
  const hillcrestBoundaries = await prisma.gradeBoundary.findMany({
    where: { schoolId: hillcrest.id },
    orderBy: { sortOrder: "asc" },
  });
  const hillcrestFirstTermId = hillcrestAcademics.termIds[TermName.FIRST];
  const hillcrestJss1AArmId = hillcrestAcademics.arms["JSS 1-A"];

  const hillcrestMathStudentIds = await seedSubjectGrades({
    schoolId: hillcrest.id,
    sessionId: hillcrestAcademics.sessionId,
    termId: hillcrestFirstTermId,
    classArmId: hillcrestJss1AArmId,
    subjectId: hillcrestSubjectIds["Mathematics"],
    subjectIndex: 0,
    boundaries: hillcrestBoundaries,
    enteredByUserId: hillcrestTeacherUserIds[0],
    publish: true,
  });
  await seedOverallResults({
    schoolId: hillcrest.id,
    sessionId: hillcrestAcademics.sessionId,
    termId: hillcrestFirstTermId,
    classArmId: hillcrestJss1AArmId,
    studentIds: hillcrestMathStudentIds,
    boundaries: hillcrestBoundaries,
  });

  console.log("Seed complete.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

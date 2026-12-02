/**
 * Seed script: data demo RekaDana yang bersih dan selaras untuk demo lintas-role.
 *
 * Jalankan:
 *   bun run db:seed           -> skip jika osis-smk-nusantara-1 sudah ada
 *   bun run db:seed -- --reset -> bersihkan data uji/demo lama lalu buat ulang data demo bersih
 */

import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { eq, ilike, inArray, or } from "drizzle-orm";
import { db } from "./index";
import {
  auditLogs,
  budgetItems,
  budgetScenarioItems,
  budgetScenarios,
  budgetVersions,
  events,
  evidenceFiles,
  expenseRequests,
  memberships,
  organizationInvites,
  organizations,
  paymentReversals,
  payments,
  sessions,
  users,
} from "./schema";
import { hashPassword } from "../auth/password";
import { uploadEvidence } from "../modules/evidence.service";

const DEMO_PASSWORD = "DemoRekaDana2026!";
const ORG_SLUG = "osis-smk-nusantara-1";
const DEMO_INVITE_CODE = "OSIS-NUSA1";

// Minimal 1x1 PNG fallback jika sharp tidak tersedia saat runtime.
const FALLBACK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

async function buildReceiptPng(params: {
  receiptNumber: string;
  vendor: string;
  title: string;
  amountText: string;
  dateText: string;
  note: string;
}): Promise<Uint8Array> {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="720" height="460" viewBox="0 0 720 460">
      <rect width="720" height="460" fill="#F6F8F7"/>
      <rect x="28" y="28" width="664" height="404" rx="14" fill="#FFFFFF" stroke="#D1E8DF" stroke-width="2"/>
      <rect x="28" y="28" width="664" height="84" rx="14" fill="#153D35"/>
      <rect x="28" y="90" width="664" height="22" fill="#153D35"/>
      <text x="56" y="72" font-family="sans-serif" font-size="24" font-weight="bold" fill="#FFFFFF">${escapeXml(params.vendor)}</text>
      <text x="56" y="96" font-family="sans-serif" font-size="14" fill="#EAF5F0">BUKTI TRANSAKSI RESMI</text>
      <text x="664" y="74" text-anchor="end" font-family="sans-serif" font-size="16" font-weight="bold" fill="#35B88A">${escapeXml(params.receiptNumber)}</text>

      <text x="56" y="156" font-family="sans-serif" font-size="14" fill="#64748B">Keperluan</text>
      <text x="56" y="184" font-family="sans-serif" font-size="22" font-weight="bold" fill="#153D35">${escapeXml(params.title)}</text>

      <line x1="56" y1="210" x2="664" y2="210" stroke="#D1E8DF" stroke-width="1.5"/>

      <text x="56" y="246" font-family="sans-serif" font-size="14" fill="#64748B">Tanggal</text>
      <text x="56" y="272" font-family="sans-serif" font-size="16" font-weight="bold" fill="#153D35">${escapeXml(params.dateText)}</text>

      <text x="380" y="246" font-family="sans-serif" font-size="14" fill="#64748B">Catatan</text>
      <text x="380" y="272" font-family="sans-serif" font-size="15" fill="#475569">${escapeXml(params.note)}</text>

      <rect x="56" y="308" width="608" height="88" rx="10" fill="#EAF5F0" stroke="#D1E8DF" stroke-width="1.5"/>
      <text x="80" y="340" font-family="sans-serif" font-size="14" fill="#475569">Total Nominal</text>
      <text x="80" y="376" font-family="sans-serif" font-size="30" font-weight="bold" fill="#153D35">${escapeXml(params.amountText)}</text>
      <rect x="518" y="334" width="122" height="36" rx="6" fill="#15803D"/>
      <text x="579" y="357" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="bold" fill="#FFFFFF">TERLAMPIR</text>
    </svg>
  `.trim();

  try {
    // Dynamic import avoids compile-time dependency if sharp is unavailable.
    const moduleName = "sharp";
    const mod = (await import(moduleName)) as {
      default: (input: Buffer) => { png: () => { toBuffer: () => Promise<Buffer> } };
    };
    const out = await mod.default(Buffer.from(svg)).png().toBuffer();
    return new Uint8Array(out);
  } catch {
    return new Uint8Array(FALLBACK_PNG);
  }
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

async function cleanupTestAndOldDemoData() {
  console.log("Membersihkan organisasi uji dan data demo lama...");

  const targetOrgs = await db
    .select({ id: organizations.id, slug: organizations.slug })
    .from(organizations)
    .where(
      or(
        eq(organizations.slug, "smk-nusantara-demo"),
        eq(organizations.slug, ORG_SLUG),
        ilike(organizations.slug, "hima-if-%"),
        ilike(organizations.slug, "org-a-%"),
        ilike(organizations.slug, "org-b-%"),
        ilike(organizations.slug, "osis-smkn1-%"),
        ilike(organizations.slug, "pramuka-smkn2-%"),
        ilike(organizations.slug, "smkn1-%"),
        ilike(organizations.slug, "smk-luar-%"),
        ilike(organizations.slug, "test-org-%"),
        ilike(organizations.slug, "audit-clean-%")
      )
    );

  const orgIds = targetOrgs.map((o) => o.id);

  const testUserRows = await db
    .select({ id: users.id })
    .from(users)
    .where(or(ilike(users.email, "%@test.id"), ilike(users.email, "%@example.com")));
  const testUserIds = testUserRows.map((u) => u.id);

  await db.transaction(async (tx) => {
    if (orgIds.length > 0) {
      const eventRows = await tx
        .select({ id: events.id })
        .from(events)
        .where(inArray(events.organizationId, orgIds));
      const eventIds = eventRows.map((e) => e.id);

      const requestRows =
        eventIds.length > 0
          ? await tx
              .select({ id: expenseRequests.id })
              .from(expenseRequests)
              .where(inArray(expenseRequests.eventId, eventIds))
          : [];
      const requestIds = requestRows.map((r) => r.id);

      const paymentRows =
        requestIds.length > 0
          ? await tx
              .select({ id: payments.id })
              .from(payments)
              .where(inArray(payments.expenseRequestId, requestIds))
          : [];
      const paymentIds = paymentRows.map((p) => p.id);

      const versionRows =
        eventIds.length > 0
          ? await tx
              .select({ id: budgetVersions.id })
              .from(budgetVersions)
              .where(inArray(budgetVersions.eventId, eventIds))
          : [];
      const versionIds = versionRows.map((v) => v.id);

      const scenarioRows =
        eventIds.length > 0
          ? await tx
              .select({ id: budgetScenarios.id })
              .from(budgetScenarios)
              .where(inArray(budgetScenarios.eventId, eventIds))
          : [];
      const scenarioIds = scenarioRows.map((s) => s.id);

      await tx.delete(auditLogs).where(inArray(auditLogs.organizationId, orgIds));
      await tx.delete(evidenceFiles).where(inArray(evidenceFiles.organizationId, orgIds));
      if (requestIds.length > 0) {
        await tx
          .delete(evidenceFiles)
          .where(inArray(evidenceFiles.expenseRequestId, requestIds));
      }
      if (paymentIds.length > 0) {
        await tx
          .delete(paymentReversals)
          .where(inArray(paymentReversals.paymentId, paymentIds));
        await tx.delete(payments).where(inArray(payments.id, paymentIds));
      }
      if (requestIds.length > 0) {
        await tx
          .delete(expenseRequests)
          .where(inArray(expenseRequests.id, requestIds));
      }
      if (versionIds.length > 0) {
        await tx
          .delete(budgetItems)
          .where(inArray(budgetItems.budgetVersionId, versionIds));
        await tx
          .delete(budgetVersions)
          .where(inArray(budgetVersions.id, versionIds));
      }
      if (scenarioIds.length > 0) {
        await tx
          .delete(budgetScenarioItems)
          .where(inArray(budgetScenarioItems.scenarioId, scenarioIds));
        await tx
          .delete(budgetScenarios)
          .where(inArray(budgetScenarios.id, scenarioIds));
      }
      if (eventIds.length > 0) {
        await tx.delete(events).where(inArray(events.id, eventIds));
      }
      await tx
        .delete(organizationInvites)
        .where(inArray(organizationInvites.organizationId, orgIds));
      await tx.delete(memberships).where(inArray(memberships.organizationId, orgIds));
      await tx.delete(organizations).where(inArray(organizations.id, orgIds));
    }

    if (testUserIds.length > 0) {
      await tx.delete(auditLogs).where(inArray(auditLogs.actorId, testUserIds));
      await tx.delete(sessions).where(inArray(sessions.userId, testUserIds));
      await tx.delete(users).where(inArray(users.id, testUserIds));
    }
  });

  console.log(
    `  Dibersihkan: ${orgIds.length} organisasi uji/lama dan ${testUserIds.length} akun uji.`
  );
}

async function seed() {
  const shouldReset = process.argv.includes("--reset");
  console.log(`Memulai seed data demo RekaDana (reset=${shouldReset})...`);

  if (shouldReset) {
    await cleanupTestAndOldDemoData();
  }

  // Idempoten: cek apakah org demo sudah ada.
  const existing = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.slug, ORG_SLUG))
    .limit(1);

  if (existing.length > 0) {
    console.log(
      `Organisasi "${ORG_SLUG}" sudah ada (id=${existing[0]!.id}). Seed dilewati.`
    );
    process.exit(0);
  }

  const passwordHash = hashPassword(DEMO_PASSWORD);

  // 1. Users: upsert 3 akun demo
  console.log("Membuat/memperbarui 3 akun demo...");
  const demoEmails = [
    "budi.santoso@demo.rekadana",
    "siti.rahayu@demo.rekadana",
    "andi.pratama@demo.rekadana",
  ];

  await db
    .insert(users)
    .values([
      { email: "budi.santoso@demo.rekadana", name: "Budi Santoso", passwordHash },
      { email: "siti.rahayu@demo.rekadana", name: "Siti Rahayu", passwordHash },
      { email: "andi.pratama@demo.rekadana", name: "Andi Pratama", passwordHash },
    ])
    .onConflictDoUpdate({
      target: users.email,
      set: { passwordHash, isActive: true, updatedAt: new Date() },
    });

  const userRows = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.email, demoEmails));

  const byEmail = Object.fromEntries(userRows.map((r) => [r.email, r]));
  const budi = byEmail["budi.santoso@demo.rekadana"]!;
  const siti = byEmail["siti.rahayu@demo.rekadana"]!;
  const andi = byEmail["andi.pratama@demo.rekadana"]!;

  // 2. Organisasi utama demo
  console.log("Membuat organisasi OSIS SMK Nusantara 1...");
  const [org] = await db
    .insert(organizations)
    .values({ name: "OSIS SMK Nusantara 1", slug: ORG_SLUG })
    .returning({ id: organizations.id });

  if (!org) throw new Error("Gagal membuat organisasi.");

  // 3. Memberships & Kode Undangan
  await db.insert(memberships).values([
    { userId: budi.id, organizationId: org.id, role: "ketua_kegiatan" },
    { userId: siti.id, organizationId: org.id, role: "bendahara" },
    { userId: andi.id, organizationId: org.id, role: "panitia_anggota" },
  ]);

  await db.insert(organizationInvites).values({
    organizationId: org.id,
    code: DEMO_INVITE_CODE,
    role: "panitia_anggota",
    createdBy: budi.id,
    isActive: true,
  });

  // 4. Dua kegiatan demo:
  //    - Pagelaran Seni Akhir Tahun: anggaran resmi aktif + pengajuan/pencairan siap demo
  //    - Studi Tour Bandung: tahap perencanaan dengan 2 skenario (Hemat & Premium defisit)
  console.log("Membuat 2 kegiatan demo...");
  const [evSeni, evTour] = await db
    .insert(events)
    .values([
      {
        organizationId: org.id,
        name: "Pagelaran Seni Akhir Tahun",
        description: "Pentas seni tahunan siswa OSIS SMK Nusantara 1.",
        participantCount: 300,
        availableFunds: "15000000",
        createdBy: budi.id,
      },
      {
        organizationId: org.id,
        name: "Studi Tour Bandung",
        description: "Kunjungan edukatif industri dan museum selama 2 hari.",
        participantCount: 120,
        availableFunds: "18000000",
        createdBy: budi.id,
      },
    ])
    .returning({ id: events.id, name: events.name });

  if (!evSeni || !evTour) throw new Error("Gagal membuat event.");

  // 5. Kegiatan A (Pagelaran Seni): Skenario final + BudgetVersion #1 approved (Rp 14.000.000 <= Pagu Rp 15.000.000)
  const [scenSeni] = await db
    .insert(budgetScenarios)
    .values({
      eventId: evSeni.id,
      name: "Skenario Final Pentas",
      description: "Rincian biaya resmi pagelaran seni akhir tahun.",
      participantCount: 300,
      createdBy: budi.id,
    })
    .returning({ id: budgetScenarios.id });

  if (!scenSeni) throw new Error("Gagal membuat skenario Pagelaran Seni.");

  const seniItemsData = [
    {
      name: "Sewa Panggung & Tenda",
      category: "Dekorasi",
      priority: "required",
      quantity: "1",
      cost: "4500000",
      total: "4500000",
    },
    {
      name: "Kostum Penampil",
      category: "Perlengkapan",
      priority: "required",
      quantity: "60",
      cost: "60000",
      total: "3600000",
    },
    {
      name: "Konsumsi Panitia & Tamu",
      category: "Konsumsi",
      priority: "normal",
      quantity: "100",
      cost: "25000",
      total: "2500000",
    },
    {
      name: "Sewa Sound System & Genset",
      category: "Teknis",
      priority: "required",
      quantity: "1",
      cost: "2200000",
      total: "2200000",
    },
    {
      name: "Dokumentasi & Spanduk",
      category: "Publikasi",
      priority: "normal",
      quantity: "1",
      cost: "1200000",
      total: "1200000",
    },
  ];

  await db.insert(budgetScenarioItems).values(
    seniItemsData.map((it) => ({
      scenarioId: scenSeni.id,
      name: it.name,
      category: it.category,
      priority: it.priority,
      quantity: it.quantity,
      estimatedUnitCost: it.cost,
    }))
  );

  const [bvSeni] = await db
    .insert(budgetVersions)
    .values({
      eventId: evSeni.id,
      sourceScenarioId: scenSeni.id,
      versionNumber: 1,
      status: "approved",
      snapshotTotal: "14000000",
      snapshotParticipantCount: 300,
      snapshotAvailableFunds: "15000000",
      submittedBy: budi.id,
      submittedAt: new Date(Date.now() - 48 * 3600 * 1000),
      reviewedBy: siti.id,
      reviewedAt: new Date(Date.now() - 36 * 3600 * 1000),
    })
    .returning({ id: budgetVersions.id });

  if (!bvSeni) throw new Error("Gagal membuat budget version Pagelaran Seni.");

  const insertedBudgetItems = await db
    .insert(budgetItems)
    .values(
      seniItemsData.map((it) => ({
        budgetVersionId: bvSeni.id,
        name: it.name,
        category: it.category,
        quantity: it.quantity,
        unitCost: it.cost,
        total: it.total,
      }))
    )
    .returning({ id: budgetItems.id, name: budgetItems.name });

  const byItemName = Object.fromEntries(insertedBudgetItems.map((i) => [i.name, i]));
  const biPanggung = byItemName["Sewa Panggung & Tenda"]!;
  const biKostum = byItemName["Kostum Penampil"]!;
  const biSound = byItemName["Sewa Sound System & Genset"]!;

  // 6. Expense requests Pagelaran Seni (paid + approved + submitted)
  const [exPanggung] = await db
    .insert(expenseRequests)
    .values({
      eventId: evSeni.id,
      budgetVersionId: bvSeni.id,
      budgetItemId: biPanggung.id,
      requestedBy: andi.id,
      title: "DP Sewa Panggung & Tenda",
      description: "Uang muka 50% sewa panggung utama ke CV Maju Bersama.",
      requestedAmount: "2250000",
      approvedAmount: "2250000",
      status: "paid",
      reviewedBy: siti.id,
      reviewedAt: new Date(Date.now() - 24 * 3600 * 1000),
    })
    .returning({ id: expenseRequests.id });

  if (!exPanggung) throw new Error("Gagal membuat expense DP panggung.");

  await db.insert(payments).values({
    expenseRequestId: exPanggung.id,
    idempotencyKey: `seed-pay-panggung-${Date.now()}`,
    amount: "2250000",
    postedBy: siti.id,
    notes: "Transfer Bank BNI ke rekening CV Maju Bersama.",
  });

  await db.insert(expenseRequests).values({
    eventId: evSeni.id,
    budgetVersionId: bvSeni.id,
    budgetItemId: biKostum.id,
    requestedBy: andi.id,
    title: "Pembelian Kostum Penampil",
    description: "Pembayaran tahap pertama 30 set kostum tari dan paduan suara.",
    requestedAmount: "1800000",
    approvedAmount: "1800000",
    status: "approved",
    reviewedBy: siti.id,
    reviewedAt: new Date(Date.now() - 12 * 3600 * 1000),
  });

  const [exSound] = await db
    .insert(expenseRequests)
    .values({
      eventId: evSeni.id,
      budgetVersionId: bvSeni.id,
      budgetItemId: biSound.id,
      requestedBy: andi.id,
      title: "Sewa Sound System & Genset",
      description: "Paket audio lapangan 5000W beserta operator selama acara.",
      requestedAmount: "2200000",
      status: "submitted",
    })
    .returning({ id: expenseRequests.id });

  if (!exSound) throw new Error("Gagal membuat expense sound system.");

  // 7. Upload 2 bukti nota nyata ke Neon Object Storage S3
  console.log("Mengunggah 2 sample bukti transaksi ke Neon Object Storage...");
  const pngPanggung = await buildReceiptPng({
    receiptNumber: "KW-2026-101",
    vendor: "CV MAJU BERSAMA",
    title: "DP Sewa Panggung & Tenda",
    amountText: "Rp 2.250.000",
    dateText: "30 Nov 2026",
    note: "Transfer BNI lunas 50%",
  });
  const upload1 = await uploadEvidence({
    expenseRequestId: exPanggung.id,
    uploadedBy: andi.id,
    organizationId: org.id,
    originalFileName: "kwitansi-dp-panggung.png",
    fileBuffer: pngPanggung,
  });
  if (!upload1.ok) {
    console.warn("Peringatan upload evidence 1:", upload1.message);
  }

  const pngSound = await buildReceiptPng({
    receiptNumber: "INV-2026-204",
    vendor: "AUDIO NUSANTARA PRO",
    title: "Sewa Sound System & Genset",
    amountText: "Rp 2.200.000",
    dateText: "02 Des 2026",
    note: "Penawaran resmi 5000W + operator",
  });
  const upload2 = await uploadEvidence({
    expenseRequestId: exSound.id,
    uploadedBy: andi.id,
    organizationId: org.id,
    originalFileName: "nota-sound-system.png",
    fileBuffer: pngSound,
  });
  if (!upload2.ok) {
    console.warn("Peringatan upload evidence 2:", upload2.message);
  }

  // 8. Kegiatan B (Studi Tour Bandung): 2 skenario (Hemat + Premium defisit) untuk demo Scenario Lab
  console.log("Membuat 2 skenario perbandingan untuk Studi Tour Bandung...");
  const [scenHemat, scenPremium] = await db
    .insert(budgetScenarios)
    .values([
      {
        eventId: evTour.id,
        name: "Skenario A: Paket Hemat",
        description: "Perjalanan 1 hari penuh tanpa menginap, sesuai pagu kas.",
        participantCount: 120,
        createdBy: budi.id,
      },
      {
        eventId: evTour.id,
        name: "Skenario B: Paket Premium",
        description: "Menginap 1 malam dengan bus executive (melebihi pagu).",
        participantCount: 120,
        createdBy: budi.id,
      },
    ])
    .returning({ id: budgetScenarios.id });

  if (!scenHemat || !scenPremium) {
    throw new Error("Gagal membuat skenario Studi Tour.");
  }

  await db.insert(budgetScenarioItems).values([
    {
      scenarioId: scenHemat.id,
      name: "Sewa Bus Pariwisata (3 Unit)",
      category: "Transportasi",
      priority: "required",
      quantity: "3",
      estimatedUnitCost: "3000000",
    },
    {
      scenarioId: scenHemat.id,
      name: "Konsumsi Peserta & Panitia",
      category: "Konsumsi",
      priority: "required",
      quantity: "120",
      estimatedUnitCost: "40000",
    },
    {
      scenarioId: scenHemat.id,
      name: "Tiket Masuk Museum & Edukasi",
      category: "Wisata",
      priority: "normal",
      quantity: "120",
      estimatedUnitCost: "20000",
    },
    {
      scenarioId: scenPremium.id,
      name: "Sewa Bus Executive (3 Unit)",
      category: "Transportasi",
      priority: "required",
      quantity: "3",
      estimatedUnitCost: "4000000",
    },
    {
      scenarioId: scenPremium.id,
      name: "Penginapan 1 Malam",
      category: "Akomodasi",
      priority: "normal",
      quantity: "60",
      estimatedUnitCost: "100000",
    },
    {
      scenarioId: scenPremium.id,
      name: "Tiket Wisata Terpadu",
      category: "Wisata",
      priority: "optional",
      quantity: "120",
      estimatedUnitCost: "20000",
    },
  ]);

  console.log("Seed demo bersih selesai.");
  console.log("--- Ringkasan ---");
  console.log(`Organisasi   : OSIS SMK Nusantara 1 (${org.id})`);
  console.log(`Kode Gabung  : ${DEMO_INVITE_CODE}`);
  console.log(`Akun Demo    : budi=${budi.id}, siti=${siti.id}, andi=${andi.id}`);
  console.log(`Kegiatan A   : ${evSeni.name} (Anggaran Resmi Rp 14.000.000, 3 pengajuan, 2 bukti)`);
  console.log(`Kegiatan B   : ${evTour.name} (2 skenario di Scenario Lab, siap diajukan)`);
  process.exit(0);
}

seed().catch((err) => {
  console.error("Seed gagal:", err);
  process.exit(1);
});

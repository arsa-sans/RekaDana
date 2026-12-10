/**
 * Seed script: data demo RekaDana yang bersih dan selaras untuk demo lintas-role.
 *
 * Jalankan:
 *   bun run db:seed            -> skip jika osis-sman-2-cendekia sudah ada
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
const ORG_NAME = "OSIS SMA Negeri 2 Cendekia";
const ORG_SLUG = "osis-sman-2-cendekia";
const DEMO_INVITE_CODE = "OSIS-SMAN2";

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
        eq(organizations.slug, "osis-smk-nusantara-1"),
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

  // 1. Users: pertahankan 3 akun demo agar tetap selaras dengan portal dan login demo.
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

  // 2. Organisasi utama demo baru
  console.log(`Membuat organisasi ${ORG_NAME}...`);
  const [org] = await db
    .insert(organizations)
    .values({ name: ORG_NAME, slug: ORG_SLUG })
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

  // 4. Dua kegiatan demo baru:
  //    - Pekan Olahraga & Bazar Siswa: anggaran resmi aktif + pengajuan/pencairan siap demo (terpilih pertama)
  //    - Kemah Bakti & LDK Siswa: tahap perencanaan dengan 2 skenario (Surplus & Defisit)
  const now = Date.now();
  const porakCreatedAt = new Date(now - 24 * 3600 * 1000);
  const kemahCreatedAt = new Date(now - 72 * 3600 * 1000);

  console.log("Membuat 2 kegiatan demo...");
  const [evPorak, evKemah] = await db
    .insert(events)
    .values([
      {
        organizationId: org.id,
        name: "Pekan Olahraga & Bazar Siswa",
        description:
          "Turnamen olahraga antar kelas dan bazar kewirausahaan siswa OSIS SMA Negeri 2 Cendekia.",
        participantCount: 240,
        availableFunds: "12000000",
        createdBy: budi.id,
        createdAt: porakCreatedAt,
        updatedAt: porakCreatedAt,
      },
      {
        organizationId: org.id,
        name: "Kemah Bakti & LDK Siswa",
        description:
          "Kegiatan pelatihan kepemimpinan siswa dan bakti sosial di bumi perkemahan selama 2 hari 1 malam.",
        participantCount: 100,
        availableFunds: "16000000",
        createdBy: budi.id,
        createdAt: kemahCreatedAt,
        updatedAt: kemahCreatedAt,
      },
    ])
    .returning({ id: events.id, name: events.name });

  if (!evPorak || !evKemah) throw new Error("Gagal membuat event.");

  // 5. Kegiatan A (Pekan Olahraga & Bazar Siswa): Skenario final + BudgetVersion #1 approved (Rp 11.000.000 <= Pagu Rp 12.000.000)
  const [scenPorak] = await db
    .insert(budgetScenarios)
    .values({
      eventId: evPorak.id,
      name: "Skenario Final Pelaksanaan",
      description: "Rincian biaya resmi Pekan Olahraga & Bazar Siswa.",
      participantCount: 240,
      createdBy: budi.id,
    })
    .returning({ id: budgetScenarios.id });

  if (!scenPorak) {
    throw new Error("Gagal membuat skenario Pekan Olahraga & Bazar Siswa.");
  }

  const porakItemsData = [
    {
      name: "Sewa Lapangan & Tenda Bazar",
      category: "Venue",
      priority: "required",
      quantity: "1",
      cost: "3500000",
      total: "3500000",
    },
    {
      name: "Piala, Medali & Perlengkapan Tanding",
      category: "Perlengkapan",
      priority: "required",
      quantity: "25",
      cost: "120000",
      total: "3000000",
    },
    {
      name: "Konsumsi Wasit, Panitia & Medis",
      category: "Konsumsi",
      priority: "normal",
      quantity: "80",
      cost: "25000",
      total: "2000000",
    },
    {
      name: "Honorarium Wasit & Tim Medis",
      category: "Operasional",
      priority: "required",
      quantity: "10",
      cost: "150000",
      total: "1500000",
    },
    {
      name: "Spanduk, ID Card & Dokumentasi",
      category: "Publikasi",
      priority: "normal",
      quantity: "1",
      cost: "1000000",
      total: "1000000",
    },
  ];

  await db.insert(budgetScenarioItems).values(
    porakItemsData.map((it) => ({
      scenarioId: scenPorak.id,
      name: it.name,
      category: it.category,
      priority: it.priority,
      quantity: it.quantity,
      estimatedUnitCost: it.cost,
    }))
  );

  const [bvPorak] = await db
    .insert(budgetVersions)
    .values({
      eventId: evPorak.id,
      sourceScenarioId: scenPorak.id,
      versionNumber: 1,
      status: "approved",
      snapshotTotal: "11000000",
      snapshotParticipantCount: 240,
      snapshotAvailableFunds: "12000000",
      submittedBy: budi.id,
      submittedAt: new Date(now - 48 * 3600 * 1000),
      reviewedBy: siti.id,
      reviewedAt: new Date(now - 36 * 3600 * 1000),
    })
    .returning({ id: budgetVersions.id });

  if (!bvPorak) {
    throw new Error("Gagal membuat budget version Pekan Olahraga & Bazar Siswa.");
  }

  const insertedBudgetItems = await db
    .insert(budgetItems)
    .values(
      porakItemsData.map((it) => ({
        budgetVersionId: bvPorak.id,
        name: it.name,
        category: it.category,
        quantity: it.quantity,
        unitCost: it.cost,
        total: it.total,
      }))
    )
    .returning({ id: budgetItems.id, name: budgetItems.name });

  const byItemName = Object.fromEntries(insertedBudgetItems.map((i) => [i.name, i]));
  const biLapangan = byItemName["Sewa Lapangan & Tenda Bazar"]!;
  const biPiala = byItemName["Piala, Medali & Perlengkapan Tanding"]!;
  const biWasit = byItemName["Honorarium Wasit & Tim Medis"]!;

  // 6. Expense requests Pekan Olahraga & Bazar Siswa (paid + approved + submitted)
  const [exLapangan] = await db
    .insert(expenseRequests)
    .values({
      eventId: evPorak.id,
      budgetVersionId: bvPorak.id,
      budgetItemId: biLapangan.id,
      requestedBy: andi.id,
      title: "DP Sewa Lapangan & 6 Tenda Bazar",
      description:
        "Uang muka 50% sewa lapangan futsal dan 6 tenda stan bazar ke CV Arena Sporta.",
      requestedAmount: "1750000",
      approvedAmount: "1750000",
      status: "paid",
      reviewedBy: siti.id,
      reviewedAt: new Date(now - 20 * 3600 * 1000),
      createdAt: new Date(now - 22 * 3600 * 1000),
      updatedAt: new Date(now - 20 * 3600 * 1000),
    })
    .returning({ id: expenseRequests.id });

  if (!exLapangan) throw new Error("Gagal membuat expense DP lapangan.");

  await db.insert(payments).values({
    expenseRequestId: exLapangan.id,
    idempotencyKey: `seed-pay-lapangan-${now}`,
    amount: "1750000",
    postedBy: siti.id,
    notes: "Transfer Bank Mandiri ke rekening CV Arena Sporta.",
  });

  await db.insert(expenseRequests).values({
    eventId: evPorak.id,
    budgetVersionId: bvPorak.id,
    budgetItemId: biPiala.id,
    requestedBy: andi.id,
    title: "Pengadaan Piala & Medali Kejuaraan",
    description:
      "Pembelian 9 set piala bergilir dan 48 medali akrilik cabang olahraga.",
    requestedAmount: "1650000",
    approvedAmount: "1650000",
    status: "approved",
    reviewedBy: siti.id,
    reviewedAt: new Date(now - 10 * 3600 * 1000),
    createdAt: new Date(now - 14 * 3600 * 1000),
    updatedAt: new Date(now - 10 * 3600 * 1000),
  });

  const [exWasit] = await db
    .insert(expenseRequests)
    .values({
      eventId: evPorak.id,
      budgetVersionId: bvPorak.id,
      budgetItemId: biWasit.id,
      requestedBy: andi.id,
      title: "Honorarium Wasit & Petugas P3K",
      description:
        "Honor 6 wasit pertandingan dan 4 petugas medis UKS selama 3 hari lomba.",
      requestedAmount: "1500000",
      status: "submitted",
      createdAt: new Date(now - 4 * 3600 * 1000),
      updatedAt: new Date(now - 4 * 3600 * 1000),
    })
    .returning({ id: expenseRequests.id });

  if (!exWasit) throw new Error("Gagal membuat expense honorarium wasit.");

  // 7. Upload 2 bukti nota nyata ke Neon Object Storage S3
  console.log("Mengunggah 2 sample bukti transaksi ke Neon Object Storage...");
  const pngLapangan = await buildReceiptPng({
    receiptNumber: "KW-2026-301",
    vendor: "CV ARENA SPORTA",
    title: "DP Sewa Lapangan & 6 Tenda Bazar",
    amountText: "Rp 1.750.000",
    dateText: "01 Des 2026",
    note: "Transfer Mandiri DP 50%",
  });
  const upload1 = await uploadEvidence({
    expenseRequestId: exLapangan.id,
    uploadedBy: andi.id,
    organizationId: org.id,
    originalFileName: "kwitansi-dp-lapangan-tenda.png",
    fileBuffer: pngLapangan,
  });
  if (!upload1.ok) {
    console.warn("Peringatan upload evidence 1:", upload1.message);
  }

  const pngWasit = await buildReceiptPng({
    receiptNumber: "INV-2026-412",
    vendor: "ASOSIASI WASIT KOTA",
    title: "Honorarium Wasit & Petugas P3K",
    amountText: "Rp 1.500.000",
    dateText: "04 Des 2026",
    note: "Surat tugas 6 wasit + 4 tim P3K",
  });
  const upload2 = await uploadEvidence({
    expenseRequestId: exWasit.id,
    uploadedBy: andi.id,
    organizationId: org.id,
    originalFileName: "surat-tugas-wasit-p3k.png",
    fileBuffer: pngWasit,
  });
  if (!upload2.ok) {
    console.warn("Peringatan upload evidence 2:", upload2.message);
  }

  // 8. Kegiatan B (Kemah Bakti & LDK Siswa): 2 skenario (Surplus + Defisit) untuk demo Scenario Lab
  console.log("Membuat 2 skenario perbandingan untuk Kemah Bakti & LDK Siswa...");
  const [scenTenda, scenBarak] = await db
    .insert(budgetScenarios)
    .values([
      {
        eventId: evKemah.id,
        name: "Skenario A: Paket Tenda Mandiri",
        description:
          "Menggunakan tenda regu sekolah dengan katering hemat, sesuai pagu kas.",
        participantCount: 100,
        createdBy: budi.id,
      },
      {
        eventId: evKemah.id,
        name: "Skenario B: Paket Barak & Materi Eksternal",
        description:
          "Menyewa barak permanen, aula multimedia, dan pemateri tamu luar sekolah (melebihi pagu).",
        participantCount: 100,
        createdBy: budi.id,
      },
    ])
    .returning({ id: budgetScenarios.id });

  if (!scenTenda || !scenBarak) {
    throw new Error("Gagal membuat skenario Kemah Bakti & LDK Siswa.");
  }

  await db.insert(budgetScenarioItems).values([
    {
      scenarioId: scenTenda.id,
      name: "Sewa Truk & Bus Angkut (2 Unit)",
      category: "Transportasi",
      priority: "required",
      quantity: "2",
      estimatedUnitCost: "2750000",
    },
    {
      scenarioId: scenTenda.id,
      name: "Konsumsi 4 Kali Makan Peserta",
      category: "Konsumsi",
      priority: "required",
      quantity: "100",
      estimatedUnitCost: "60000",
    },
    {
      scenarioId: scenTenda.id,
      name: "Sewa Bumi Perkemahan & Aula",
      category: "Lokasi",
      priority: "required",
      quantity: "1",
      estimatedUnitCost: "2000000",
    },
    {
      scenarioId: scenTenda.id,
      name: "Paket Sembako Bakti Sosial",
      category: "Kegiatan",
      priority: "normal",
      quantity: "20",
      estimatedUnitCost: "50000",
    },
    {
      scenarioId: scenBarak.id,
      name: "Sewa Bus Pariwisata AC (2 Unit)",
      category: "Transportasi",
      priority: "required",
      quantity: "2",
      estimatedUnitCost: "3500000",
    },
    {
      scenarioId: scenBarak.id,
      name: "Sewa Barak Permanen & Aula",
      category: "Akomodasi",
      priority: "required",
      quantity: "100",
      estimatedUnitCost: "55000",
    },
    {
      scenarioId: scenBarak.id,
      name: "Konsumsi Prasmanan Peserta",
      category: "Konsumsi",
      priority: "required",
      quantity: "100",
      estimatedUnitCost: "50000",
    },
    {
      scenarioId: scenBarak.id,
      name: "Honor Pemateri & Paket Baksos",
      category: "Kegiatan",
      priority: "optional",
      quantity: "1",
      estimatedUnitCost: "1500000",
    },
  ]);

  console.log("Seed demo bersih selesai.");
  console.log("--- Ringkasan ---");
  console.log(`Organisasi   : ${ORG_NAME} (${org.id})`);
  console.log(`Kode Gabung  : ${DEMO_INVITE_CODE}`);
  console.log(`Akun Demo    : budi=${budi.id}, siti=${siti.id}, andi=${andi.id}`);
  console.log(
    `Kegiatan A   : ${evPorak.name} (Anggaran Resmi Rp 11.000.000, 3 pengajuan, 2 bukti)`
  );
  console.log(
    `Kegiatan B   : ${evKemah.name} (2 skenario di Scenario Lab, siap diajukan)`
  );
  process.exit(0);
}

seed().catch((err) => {
  console.error("Seed gagal:", err);
  process.exit(1);
});

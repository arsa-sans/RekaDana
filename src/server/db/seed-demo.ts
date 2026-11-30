/**
 * Seed script: data demo RekaDana untuk pengujian Fase K.
 *
 * Jalankan: bun run db:seed
 *
 * Idempoten: skip jika organisasi demo sudah ada.
 */

import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import { db } from "./index";
import {
  budgetItems,
  budgetScenarioItems,
  budgetScenarios,
  budgetVersions,
  events,
  expenseRequests,
  memberships,
  organizations,
  payments,
  users,
} from "./schema";
import { hashPassword } from "../auth/password";

const DEMO_PASSWORD = "DemoRekaDana2026!";
const ORG_SLUG = "osis-smk-nusantara-1";

async function seed() {
  console.log("Memulai seed data demo RekaDana...");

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

  // 1. Users — upsert (insert or update password if email exists)
  console.log("Membuat/memperbarui 3 user demo...");

  const demoEmails = [
    "budi.santoso@demo.rekadana",
    "siti.rahayu@demo.rekadana",
    "andi.pratama@demo.rekadana",
  ];

  const userValues = [
    { email: "budi.santoso@demo.rekadana", name: "Budi Santoso", passwordHash },
    { email: "siti.rahayu@demo.rekadana", name: "Siti Rahayu", passwordHash },
    { email: "andi.pratama@demo.rekadana", name: "Andi Pratama", passwordHash },
  ];

  await db
    .insert(users)
    .values(userValues)
    .onConflictDoUpdate({
      target: users.email,
      set: { passwordHash, updatedAt: new Date() },
    });

  const rows = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.email, demoEmails));

  const byEmail = Object.fromEntries(rows.map((r) => [r.email, r]));
  const budi = byEmail["budi.santoso@demo.rekadana"]!;
  const siti = byEmail["siti.rahayu@demo.rekadana"]!;
  const andi = byEmail["andi.pratama@demo.rekadana"]!;
  console.log(`  budi=${budi.id}, siti=${siti.id}, andi=${andi.id}`);

  // 2. Organisasi
  console.log("Membuat organisasi...");
  const [org] = await db
    .insert(organizations)
    .values({ name: "OSIS SMK Nusantara 1", slug: ORG_SLUG })
    .returning({ id: organizations.id });

  if (!org) throw new Error("Gagal membuat organisasi.");
  console.log(`  org=${org.id}`);

  // 3. Memberships
  console.log("Mendaftarkan memberships...");
  await db.insert(memberships).values([
    { userId: budi.id, organizationId: org.id, role: "ketua_kegiatan" },
    { userId: siti.id, organizationId: org.id, role: "bendahara" },
    { userId: andi.id, organizationId: org.id, role: "panitia_anggota" },
  ]);

  // 4. Events
  console.log("Membuat 2 event...");
  const [evTour, evSeni] = await db
    .insert(events)
    .values([
      {
        organizationId: org.id,
        name: "Studi Tour Bandung",
        description: "Kunjungan edukatif ke Bandung selama 3 hari.",
        participantCount: 120,
        availableFunds: "18000000",
        createdBy: budi.id,
      },
      {
        organizationId: org.id,
        name: "Pagelaran Seni Akhir Tahun",
        description: "Pentas seni tahunan OSIS SMK Nusantara 1.",
        participantCount: 300,
        availableFunds: "12000000",
        createdBy: budi.id,
      },
    ])
    .returning({ id: events.id, name: events.name });

  if (!evTour || !evSeni) throw new Error("Gagal membuat event.");
  console.log(`  tour=${evTour.id}, seni=${evSeni.id}`);

  // 5. Skenario anggaran — Studi Tour
  console.log("Membuat skenario anggaran Studi Tour...");
  const [scenTour] = await db
    .insert(budgetScenarios)
    .values({
      eventId: evTour.id,
      name: "Skenario Utama",
      description: "Anggaran standar studi tour 3 hari.",
      participantCount: 120,
      createdBy: budi.id,
    })
    .returning({ id: budgetScenarios.id });

  if (!scenTour) throw new Error("Gagal membuat skenario.");

  await db.insert(budgetScenarioItems).values([
    {
      scenarioId: scenTour.id,
      name: "Bus Pariwisata",
      category: "Transportasi",
      priority: "high",
      quantity: "3",
      estimatedUnitCost: "4000000",
    },
    {
      scenarioId: scenTour.id,
      name: "Penginapan per malam",
      category: "Akomodasi",
      priority: "high",
      quantity: "2",
      estimatedUnitCost: "3600000",
    },
    {
      scenarioId: scenTour.id,
      name: "Makan per hari",
      category: "Konsumsi",
      priority: "normal",
      quantity: "3",
      estimatedUnitCost: "1200000",
    },
    {
      scenarioId: scenTour.id,
      name: "Tiket masuk wisata",
      category: "Wisata",
      priority: "normal",
      quantity: "120",
      estimatedUnitCost: "50000",
    },
  ]);

  // 6. Budget version — submitted & approved
  console.log("Membuat budget version approved untuk Studi Tour...");
  const snapshotTotal = (3 * 4_000_000 + 2 * 3_600_000 + 3 * 1_200_000 + 120 * 50_000).toString();

  const [bvTour] = await db
    .insert(budgetVersions)
    .values({
      eventId: evTour.id,
      sourceScenarioId: scenTour.id,
      versionNumber: 1,
      status: "approved",
      snapshotTotal,
      snapshotParticipantCount: 120,
      snapshotAvailableFunds: "18000000",
      submittedBy: budi.id,
      submittedAt: new Date(),
      reviewedBy: siti.id,
      reviewedAt: new Date(),
    })
    .returning({ id: budgetVersions.id });

  if (!bvTour) throw new Error("Gagal membuat budget version.");

  // Budget items (snapshot dari skenario)
  const [biTransport, biAkomodasi, biKonsumsi, biWisata] = await db
    .insert(budgetItems)
    .values([
      {
        budgetVersionId: bvTour.id,
        name: "Bus Pariwisata",
        category: "Transportasi",
        quantity: "3",
        unitCost: "4000000",
        total: "12000000",
      },
      {
        budgetVersionId: bvTour.id,
        name: "Penginapan per malam",
        category: "Akomodasi",
        quantity: "2",
        unitCost: "3600000",
        total: "7200000",
      },
      {
        budgetVersionId: bvTour.id,
        name: "Makan per hari",
        category: "Konsumsi",
        quantity: "3",
        unitCost: "1200000",
        total: "3600000",
      },
      {
        budgetVersionId: bvTour.id,
        name: "Tiket masuk wisata",
        category: "Wisata",
        quantity: "120",
        unitCost: "50000",
        total: "6000000",
      },
    ])
    .returning({ id: budgetItems.id });

  if (!biTransport || !biAkomodasi || !biKonsumsi || !biWisata) {
    throw new Error("Gagal membuat budget items.");
  }

  // 7. Expense requests
  console.log("Membuat expense requests...");
  const [exTransport] = await db
    .insert(expenseRequests)
    .values({
      eventId: evTour.id,
      budgetVersionId: bvTour.id,
      budgetItemId: biTransport.id,
      requestedBy: andi.id,
      title: "Pembayaran Bus Pariwisata",
      description: "DP 50% sewa 3 unit bus Bandung PP.",
      requestedAmount: "6000000",
      approvedAmount: "6000000",
      status: "approved",
      reviewedBy: siti.id,
      reviewedAt: new Date(),
    })
    .returning({ id: expenseRequests.id });

  if (!exTransport) throw new Error("Gagal membuat expense request.");

  // Payment untuk expense yang approved
  console.log("Mencatat pembayaran...");
  await db.insert(payments).values({
    expenseRequestId: exTransport.id,
    idempotencyKey: `seed-pay-transport-${Date.now()}`,
    amount: "6000000",
    postedBy: siti.id,
    notes: "Transfer via BNI ke rekening PO Wisata Nusantara.",
  });

  // Update status ke paid
  await db
    .update(expenseRequests)
    .set({ status: "paid" })
    .where(eq(expenseRequests.id, exTransport.id));

  // Expense request ke-2 — masih submitted (menunggu approval)
  await db.insert(expenseRequests).values({
    eventId: evTour.id,
    budgetVersionId: bvTour.id,
    budgetItemId: biAkomodasi.id,
    requestedBy: andi.id,
    title: "Reservasi Hotel Bandung",
    description: "2 malam x 10 kamar kapasitas 12 orang.",
    requestedAmount: "7200000",
    status: "submitted",
  });

  // 8. Skenario anggaran — Pagelaran Seni (draft, belum submitted)
  console.log("Membuat skenario Pagelaran Seni...");
  const [scenSeni] = await db
    .insert(budgetScenarios)
    .values({
      eventId: evSeni.id,
      name: "Draft Awal",
      description: "Rancangan awal anggaran pagelaran seni.",
      participantCount: 300,
      createdBy: budi.id,
    })
    .returning({ id: budgetScenarios.id });

  if (!scenSeni) throw new Error("Gagal membuat skenario seni.");

  await db.insert(budgetScenarioItems).values([
    {
      scenarioId: scenSeni.id,
      name: "Sewa Panggung",
      category: "Dekorasi",
      priority: "high",
      quantity: "1",
      estimatedUnitCost: "5000000",
    },
    {
      scenarioId: scenSeni.id,
      name: "Sound System",
      category: "Teknis",
      priority: "high",
      quantity: "1",
      estimatedUnitCost: "3000000",
    },
    {
      scenarioId: scenSeni.id,
      name: "Kostum peserta",
      category: "Perlengkapan",
      priority: "normal",
      quantity: "50",
      estimatedUnitCost: "80000",
    },
  ]);

  console.log("Seed selesai.");
  console.log("--- Ringkasan ---");
  console.log(`Organisasi : OSIS SMK Nusantara 1 (${org.id})`);
  console.log(`Users      : budi=${budi.id}, siti=${siti.id}, andi=${andi.id}`);
  console.log(`Events     : tour=${evTour.id}, seni=${evSeni.id}`);
  console.log(`Budget ver : ${bvTour.id} (approved)`);
  process.exit(0);
}

seed().catch((err) => {
  console.error("Seed gagal:", err);
  process.exit(1);
});

import { pathToFileURL } from "node:url";

import { getAuth, initializeAuth } from "../src/config/auth.js";
import { connectDatabase } from "../src/config/db.js";
import { env } from "../src/config/env.js";
import { BatchModel } from "../src/modules/batches/batch.model.js";
import { CropModel, normalizeCropName } from "../src/modules/crops/crop.model.js";
import { OrderModel } from "../src/modules/orders/order.model.js";
import { PaymentModel } from "../src/modules/payments/payment.model.js";
import { UserModel, type UserLeanDocument } from "../src/modules/users/user.model.js";
import {
  SEED_BATCHES,
  SEED_CROPS,
  SEED_PASSWORD,
  SEED_PAID_ORDERS,
  SEED_USERS,
  seedBatchHarvestDate,
  type SeedUser,
} from "./seed-data.js";

/**
 * Idempotent development seed: safe to rerun (existing demo users, crops by
 * normalized name, batches by title, and paid orders by tranId are skipped).
 * Refuses to run in production unless ALLOW_PROD_SEED=true is set locally.
 */
async function ensureSeedUser(seedUser: SeedUser) {
  const email = seedUser.email.toLowerCase();

  let existing = (await UserModel.findOne({ email }).lean()) as UserLeanDocument | null;
  let created = false;
  if (!existing) {
    const auth = getAuth();
    const result = await auth.api.signUpEmail({
      body: {
        name: seedUser.name,
        email,
        password: SEED_PASSWORD,
        phone: seedUser.phone,
        district: seedUser.district,
        address: seedUser.address,
        farmName: seedUser.farmName,
      },
    });
    created = true;
    existing = (await UserModel.findOne({ email }).lean()) as UserLeanDocument | null;
    if (!existing && result.user?.id) {
      existing = (await UserModel.findById(result.user.id).lean()) as UserLeanDocument | null;
    }
  }

  if (!existing) {
    throw new Error(`Failed to create seed user ${email}`);
  }

  await UserModel.findByIdAndUpdate(existing._id, {
    $set: { role: seedUser.role, isVerified: seedUser.isVerified, farmName: seedUser.farmName },
  });

  return { user: existing, created };
}

async function main(): Promise<void> {
  if (env.nodeEnv === "production" && process.env.ALLOW_PROD_SEED !== "true") {
    console.error("Refusing to seed a production database. Set ALLOW_PROD_SEED=true locally only if you really mean it.");
    process.exit(1);
  }

  await connectDatabase();
  initializeAuth();

  const cropIdByName = new Map<string, string>();
  let cropsCreated = 0;
  let cropsUpdated = 0;
  for (const crop of SEED_CROPS) {
    const nameLower = normalizeCropName(crop.name);
    // Idempotent reconciliation of the demo crop master: refresh presentation
    // fields only. Never changes the crop's _id/name or deletes anything.
    const existing = await CropModel.exists({ nameLower });
    const saved = await CropModel.findOneAndUpdate(
      { nameLower },
      {
        $set: {
          category: crop.category,
          description: crop.description,
          image: crop.image,
          season: crop.season,
          isActive: true,
        },
        $setOnInsert: { name: crop.name, nameLower },
      },
      { upsert: true, returnDocument: "after" },
    ).lean();
    if (existing) cropsUpdated += 1;
    else cropsCreated += 1;
    cropIdByName.set(crop.name, String(saved?._id));
  }
  console.log(`Crops: ${cropsCreated} created, ${cropsUpdated} updated (${cropIdByName.size} ready).`);

  const userIdByEmail = new Map<string, string>();
  let usersCreated = 0;
  for (const seedUser of SEED_USERS) {
    const { user, created } = await ensureSeedUser(seedUser);
    if (created) usersCreated += 1;
    userIdByEmail.set(seedUser.email.toLowerCase(), String(user._id));
  }
  console.log(
    `Users: ${usersCreated} created, ${userIdByEmail.size - usersCreated} already existed (demo password is in scripts/seed-data.ts - development only).`,
  );

  const batchIdByTitle = new Map<string, string>();
  const batchSpecByTitle = new Map(SEED_BATCHES.map((spec) => [spec.title, spec] as const));
  let batchesCreated = 0;
  let batchesReconciled = 0;

  for (const spec of SEED_BATCHES) {
    const cropId = cropIdByName.get(spec.cropName);
    const operatorId = userIdByEmail.get(spec.operatorEmail);
    if (!cropId || !operatorId) {
      throw new Error(`Missing crop/operator seed dependency for batch "${spec.title}"`);
    }
    const seedOperator = SEED_USERS.find((user) => user.email === spec.operatorEmail);
    const farmName = seedOperator?.farmName ?? "Seed Farm";
    const operatorName = seedOperator?.name ?? "Seed Operator";

    const existing = await BatchModel.findOne({ title: spec.title }).lean();
    if (existing) {
      // Demo batch reconciliation: fix supplier identity and image only.
      // Quantities, status, dates and any orders are deliberately untouched.
      await BatchModel.updateOne(
        { _id: existing._id },
        { $set: { operator: operatorId, operatorName, operatorEmail: spec.operatorEmail, farmName, farmVerified: true, image: spec.image } },
      );
      batchIdByTitle.set(spec.title, String(existing._id));
      batchesReconciled += 1;
      continue;
    }

    const created = await BatchModel.create({
      title: spec.title,
      crop: cropId,
      cropName: spec.cropName,
      category: SEED_CROPS.find((crop) => crop.name === spec.cropName)?.category ?? "Other",
      operator: operatorId,
      farmName: SEED_USERS.find((user) => user.email === spec.operatorEmail)?.farmName ?? "Seed Farm",
      farmVerified: true,
      district: spec.district,
      harvestDate: seedBatchHarvestDate(spec),
      pricePerKg: spec.pricePerKg,
      deliveryCharge: spec.deliveryCharge,
      minOrderKg: spec.minOrderKg,
      totalKg: spec.totalKg,
      availableKg: spec.availableKg,
      status: spec.status,
      description: spec.description,
      image: spec.image,
      operatorName,
      operatorEmail: spec.operatorEmail,
    });
    batchIdByTitle.set(spec.title, String(created._id));
    batchesCreated += 1;
  }
  console.log(
    `Batches: ${batchesCreated} created, ${batchesReconciled} reconciled (${batchIdByTitle.size} ready).`,
  );

  const buyerId = userIdByEmail.get("buyer@krishihaat.demo");
  if (!buyerId) {
    throw new Error("Seed buyer user is missing.");
  }

  let createdOrders = 0;
  let skippedOrders = 0;
  for (const paidOrder of SEED_PAID_ORDERS) {
    const existingPayment = await PaymentModel.findOne({ tranId: paidOrder.tranId }).lean();
    if (existingPayment) {
      skippedOrders += 1;
      continue;
    }

    const spec = batchSpecByTitle.get(paidOrder.batchTitle);
    const batchId = batchIdByTitle.get(paidOrder.batchTitle);
    if (!spec || !batchId) {
      throw new Error(`Seed paid order references unknown batch "${paidOrder.batchTitle}"`);
    }

    const totalAmount = paidOrder.quantityKg * spec.pricePerKg + spec.deliveryCharge;
    const order = await OrderModel.create({
      batchId,
      batchTitle: spec.title,
      cropName: spec.cropName,
      image: spec.image,
      harvestDate: seedBatchHarvestDate(spec),
      operatorEmail: spec.operatorEmail,
      farmName: SEED_USERS.find((user) => user.email === spec.operatorEmail)?.farmName ?? "Seed Farm",
      buyerName: "Demo Buyer",
      buyerEmail: "buyer@krishihaat.demo",
      buyerPhone: "01700000003",
      deliveryAddress: "Banani, Dhaka",
      deliveryDistrict: "Dhaka",
      quantityKg: paidOrder.quantityKg,
      pricePerKg: spec.pricePerKg,
      deliveryCharge: spec.deliveryCharge,
      totalAmount,
      status: "confirmed",
      paymentStatus: "paid",
      tranId: paidOrder.tranId,
      user: buyerId,
      orderType: "normal",
    });

    await PaymentModel.create({
      orderId: order._id,
      batchId,
      user: buyerId,
      amount: totalAmount,
      currency: "BDT",
      tranId: paidOrder.tranId,
      valId: `SEED-VAL-${paidOrder.tranId}`,
      cardType: "bKash",
      buyerEmail: "buyer@krishihaat.demo",
      operatorEmail: spec.operatorEmail,
      cropName: spec.cropName,
      status: "VALID",
      validatedAt: new Date(),
    });
    createdOrders += 1;
  }

  console.log(
    `Seed complete. Paid orders created this run: ${createdOrders}, already present: ${skippedOrders}.`,
  );
  console.log(
    "Demo logins (development only): admin@krishihaat.demo / operator1@krishihaat.demo / operator-pending@krishihaat.demo / buyer@krishihaat.demo - password in scripts/seed-data.ts",
  );
  process.exit(0);
}

const entryPoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : undefined;

if (entryPoint === import.meta.url) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Seed failed: ${message}`);
    process.exit(1);
  });
}

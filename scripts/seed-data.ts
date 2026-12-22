export interface SeedCrop {
  name: string;
  category: string;
  description: string;
  imageUrl: string;
}

export interface SeedUser {
  name: string;
  email: string;
  phone: string;
  district: string;
  address: string;
  farmName?: string;
  role: "user" | "operator" | "admin";
  isVerified: boolean;
}

/** Demo accounts created by the seed script. Development only — never use in production. */
export const SEED_PASSWORD = "Demo1234";

export const SEED_CROPS: SeedCrop[] = [
  { name: "Himsagar Mango", category: "Fruit", description: "Rajshahi Himsagar and Amrapali mangoes, tree-ripened.", imageUrl: "/images/design/mango-crate.webp" },
  { name: "Bombay Lychee", category: "Fruit", description: "Dinajpur Bombay lychees, fragrant and juicy.", imageUrl: "/images/design/lychee-basket.webp" },
  { name: "Chinigura Aromatic Rice", category: "Rice & Grain", description: "Fine-grain aromatic Chinigura rice from Naogaon.", imageUrl: "/images/design/chinigura-rice-sack.webp" },
  { name: "Sundarbans Raw Honey", category: "Honey & Dairy", description: "Raw Sundarbans forest honey, hand harvested.", imageUrl: "/images/design/sundarbans-honey-jars.webp" },
  { name: "Padma River Hilsa", category: "Fish", description: "Premium Padma hilsa, 1kg and above.", imageUrl: "/images/design/padma-hilsa-fish.webp" },
  { name: "Organic Potato", category: "Vegetable", description: "Freshly harvested organic potatoes from Munshiganj.", imageUrl: "/images/design/munshiganj-potatoes.webp" },
  { name: "Bogura Dried Chili", category: "Spice", description: "Sun-dried red chilies from Bogura.", imageUrl: "/images/design/dried-chilies-market.webp" },
  { name: "Madhupur Pineapple", category: "Fruit", description: "Sweet Madhupur pineapples, naturally ripened.", imageUrl: "/images/design/pineapple-crate.webp" },
  { name: "Sagor Kola Banana", category: "Fruit", description: "Sweet Sagor Kola bananas from Narsingdi.", imageUrl: "/images/design/banana-basket.webp" },
];

export const SEED_USERS: SeedUser[] = [
  {
    name: "Barind Mango Growers",
    email: "operator1@krishihaat.demo",
    phone: "01700000001",
    district: "Chapainawabganj",
    address: "Shibganj, Chapainawabganj",
    farmName: "Barind Mango Growers",
    role: "operator",
    isVerified: true,
  },
  {
    name: "Meghna Fisherfolk Co-op",
    email: "operator2@krishihaat.demo",
    phone: "01700000002",
    district: "Chandpur",
    address: "Chandpur Sadar, Chandpur",
    farmName: "Meghna Fisherfolk Co-op",
    role: "operator",
    isVerified: true,
  },
  {
    name: "Demo Buyer",
    email: "buyer@krishihaat.demo",
    phone: "01700000003",
    district: "Dhaka",
    address: "Banani, Dhaka",
    role: "user",
    isVerified: false,
  },
];

export interface SeedBatchSpec {
  title: string;
  cropName: string;
  operatorEmail: string;
  district: string;
  harvestInDays: number;
  pricePerKg: number;
  deliveryCharge: number;
  minOrderKg: number;
  totalKg: number;
  availableKg: number;
  status: "Open" | "Dispatched" | "Delivered" | "Cancelled";
  description: string;
}

export const SEED_BATCHES: SeedBatchSpec[] = [
  { title: "Rajshahi Himsagar Mango, Early Harvest", cropName: "Himsagar Mango", operatorEmail: "operator1@krishihaat.demo", district: "Chapainawabganj", harvestInDays: 14, pricePerKg: 120, deliveryCharge: 60, minOrderKg: 5, totalKg: 1000, availableKg: 840, status: "Open", description: "Hand-picked Himsagar mangoes at natural tree maturity from the Shibganj orchard belt." },
  { title: "Dinajpur Bombay Lychee, Cluster Harvest", cropName: "Bombay Lychee", operatorEmail: "operator1@krishihaat.demo", district: "Dinajpur", harvestInDays: 10, pricePerKg: 180, deliveryCharge: 60, minOrderKg: 5, totalKg: 500, availableKg: 420, status: "Open", description: "Fragrant Bombay lychees picked at peak ripeness." },
  { title: "Naogaon Chinigura Aromatic Rice", cropName: "Chinigura Aromatic Rice", operatorEmail: "operator2@krishihaat.demo", district: "Naogaon", harvestInDays: 30, pricePerKg: 145, deliveryCharge: 60, minOrderKg: 5, totalKg: 1200, availableKg: 1120, status: "Open", description: "Freshly milled fine-grain aromatic Chinigura rice." },
  { title: "Sundarbans Raw Honey, Khalisha Blossom", cropName: "Sundarbans Raw Honey", operatorEmail: "operator2@krishihaat.demo", district: "Satkhira", harvestInDays: 5, pricePerKg: 950, deliveryCharge: 80, minOrderKg: 1, totalKg: 100, availableKg: 0, status: "Open", description: "Raw, unprocessed Sundarbans honey — sold out for this season." },
  { title: "Chandpur Morning Catch Hilsa", cropName: "Padma River Hilsa", operatorEmail: "operator2@krishihaat.demo", district: "Chandpur", harvestInDays: -2, pricePerKg: 1450, deliveryCharge: 100, minOrderKg: 1, totalKg: 300, availableKg: 180, status: "Dispatched", description: "Premium Padma hilsa dispatched after morning catch." },
  { title: "Munshiganj Organic Potato Harvest", cropName: "Organic Potato", operatorEmail: "operator1@krishihaat.demo", district: "Munshiganj", harvestInDays: -10, pricePerKg: 48, deliveryCharge: 50, minOrderKg: 10, totalKg: 2000, availableKg: 1400, status: "Delivered", description: "Freshly dug organic potatoes, delivered." },
  { title: "Rajshahi Himsagar Mango, Mid Season", cropName: "Himsagar Mango", operatorEmail: "operator1@krishihaat.demo", district: "Rajshahi", harvestInDays: -20, pricePerKg: 130, deliveryCharge: 60, minOrderKg: 5, totalKg: 800, availableKg: 500, status: "Delivered", description: "Mid-season Himsagar lot, fully delivered." },
  { title: "Madhupur Pineapple Orchard Lot", cropName: "Madhupur Pineapple", operatorEmail: "operator2@krishihaat.demo", district: "Tangail", harvestInDays: 18, pricePerKg: 95, deliveryCharge: 60, minOrderKg: 5, totalKg: 600, availableKg: 480, status: "Open", description: "Naturally ripened Madhupur pineapples." },
  { title: "Bogura Dried Chili, Sun-Cured Lot", cropName: "Bogura Dried Chili", operatorEmail: "operator1@krishihaat.demo", district: "Bogura", harvestInDays: -3, pricePerKg: 320, deliveryCharge: 40, minOrderKg: 2, totalKg: 200, availableKg: 90, status: "Dispatched", description: "Sun-dried red chilies in transit." },
  { title: "Narsingdi Sagor Kola Banana Harvest", cropName: "Sagor Kola Banana", operatorEmail: "operator2@krishihaat.demo", district: "Narsingdi", harvestInDays: 12, pricePerKg: 65, deliveryCharge: 50, minOrderKg: 5, totalKg: 700, availableKg: 650, status: "Open", description: "Fresh Sagor Kola banana bunches." },
  { title: "Cancelled Mango Trial Lot", cropName: "Himsagar Mango", operatorEmail: "operator1@krishihaat.demo", district: "Chapainawabganj", harvestInDays: 20, pricePerKg: 115, deliveryCharge: 60, minOrderKg: 5, totalKg: 400, availableKg: 400, status: "Cancelled", description: "Cancelled showcase lot retained for status coverage." },
];

export interface SeedPaidOrderSpec {
  batchTitle: string;
  quantityKg: number;
  tranId: string;
}

/** Paid orders whose quantities never exceed each batch's sold quantity. */
export const SEED_PAID_ORDERS: SeedPaidOrderSpec[] = [
  { batchTitle: "Chandpur Morning Catch Hilsa", quantityKg: 70, tranId: "SEED-HILSA-001" },
  { batchTitle: "Chandpur Morning Catch Hilsa", quantityKg: 50, tranId: "SEED-HILSA-002" },
  { batchTitle: "Munshiganj Organic Potato Harvest", quantityKg: 300, tranId: "SEED-POTATO-001" },
  { batchTitle: "Munshiganj Organic Potato Harvest", quantityKg: 300, tranId: "SEED-POTATO-002" },
  { batchTitle: "Sundarbans Raw Honey, Khalisha Blossom", quantityKg: 100, tranId: "SEED-HONEY-001" },
  { batchTitle: "Rajshahi Himsagar Mango, Mid Season", quantityKg: 300, tranId: "SEED-MANGO-001" },
];

export function seedBatchHarvestDate(spec: SeedBatchSpec, now: Date = new Date()): Date {
  return new Date(now.getTime() + spec.harvestInDays * 86400000);
}

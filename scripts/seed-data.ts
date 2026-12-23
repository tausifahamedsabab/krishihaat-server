export interface SeedCrop {
  name: string;
  category: string;
  description: string;
  image: string;
  season: string;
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
  { name: "Himsagar Mango", category: "Fruit", description: "Rajshahi Himsagar and Amrapali mangoes, tree-ripened.", image: "/images/design/mango-crate.webp", season: "May to July" },
  { name: "Bombay Lychee", category: "Fruit", description: "Dinajpur Bombay lychees, fragrant and juicy.", image: "/images/design/lychee-basket.webp", season: "May to June" },
  { name: "Chinigura Aromatic Rice", category: "Rice & Grain", description: "Fine-grain aromatic Chinigura rice from Naogaon.", image: "/images/design/chinigura-rice-sack.webp", season: "November to January" },
  { name: "Sundarbans Raw Honey", category: "Honey & Dairy", description: "Raw Sundarbans forest honey, hand harvested.", image: "/images/design/sundarbans-honey-jars.webp", season: "March to May" },
  { name: "Padma River Hilsa", category: "Fish", description: "Premium Padma hilsa, 1kg and above.", image: "/images/design/padma-hilsa-fish.webp", season: "August to October" },
  { name: "Organic Potato", category: "Vegetable", description: "Freshly harvested organic potatoes from Munshiganj.", image: "/images/design/munshiganj-potatoes.webp", season: "December to February" },
  { name: "Bogura Dried Chili", category: "Spice", description: "Sun-dried red chilies from Bogura.", image: "/images/design/dried-chilies-market.webp", season: "December to March" },
  { name: "Madhupur Pineapple", category: "Fruit", description: "Sweet Madhupur pineapples, naturally ripened.", image: "/images/design/pineapple-crate.webp", season: "June to September" },
  { name: "Sagor Kola Banana", category: "Fruit", description: "Sweet Sagor Kola bananas from Narsingdi.", image: "/images/design/banana-basket.webp", season: "Year-round" },
  { name: "Cauliflower", category: "Vegetable", description: "Winter cauliflower, mild and firm-headed.", image: "/images/design/cauliflower-illustration.webp", season: "November to February" },
  { name: "Cabbage", category: "Vegetable", description: "Winter cabbage from northern Bangladesh.", image: "/images/design/cabbage-illustration.webp", season: "November to February" },
  { name: "Carrot", category: "Vegetable", description: "Winter carrots, sweet and crunchy.", image: "/images/design/carrot-illustration.webp", season: "November to February" },
  { name: "Radish", category: "Vegetable", description: "Fresh winter radish (mula), crisp and mild.", image: "/images/design/radish-illustration.webp", season: "November to February" },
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
  // Additional fictional demo operators (all @krishihaat.demo). These are
  // clearly demo organizations, not real-world farmer identities.
  {
    name: "Sundarbans Honey Collectors",
    email: "operator3@krishihaat.demo",
    phone: "01700000004",
    district: "Satkhira",
    address: "Shyamnagar, Satkhira",
    farmName: "Sundarbans Honey Collectors",
    role: "operator",
    isVerified: true,
  },
  {
    name: "Naogaon Rice Growers",
    email: "operator4@krishihaat.demo",
    phone: "01700000005",
    district: "Naogaon",
    address: "Sadar, Naogaon",
    farmName: "Naogaon Rice Growers",
    role: "operator",
    isVerified: true,
  },
  {
    name: "Bogura Spice Growers",
    email: "operator5@krishihaat.demo",
    phone: "01700000006",
    district: "Bogura",
    address: "Sherpur, Bogura",
    farmName: "Bogura Spice Growers",
    role: "operator",
    isVerified: true,
  },
  {
    name: "Narsingdi Fruit Growers",
    email: "operator6@krishihaat.demo",
    phone: "01700000007",
    district: "Narsingdi",
    address: "Sadar, Narsingdi",
    farmName: "Narsingdi Fruit Growers",
    role: "operator",
    isVerified: true,
  },
  {
    name: "Winter Vegetable Growers Co-op",
    email: "operator7@krishihaat.demo",
    phone: "01700000008",
    district: "Dhaka",
    address: "Demo co-op office, Dhaka",
    farmName: "Winter Vegetable Growers Co-op",
    role: "operator",
    isVerified: true,
  },
  {
    name: "Madhupur Pineapple Growers",
    email: "operator8@krishihaat.demo",
    phone: "01700000009",
    district: "Tangail",
    address: "Madhupur, Tangail",
    farmName: "Madhupur Pineapple Growers",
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
  {
    name: "KrishiHaat Admin",
    email: "admin@krishihaat.demo",
    phone: "01700000010",
    district: "Dhaka",
    address: "Demo admin office, Dhaka",
    role: "admin",
    isVerified: true,
  },
  {
    name: "Nabin Farmer Group",
    email: "operator-pending@krishihaat.demo",
    phone: "01700000011",
    district: "Jashore",
    address: "Demo office, Jashore",
    farmName: "Nabin Farmers",
    role: "operator",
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
  status: "open" | "dispatched" | "delivered" | "cancelled";
  description: string;
  image?: string;
}

/**
 * Curated winter-season set (December 2026): six genuinely Open public lots
 * (one sold out) whose crops match the optimized Stitch imagery, plus
 * dispatched/delivered/cancelled showcase lots retained for status coverage.
 * Harvest offsets are relative to the seed run date so Open lots stay upcoming.
 */
export const SEED_BATCHES: SeedBatchSpec[] = [
  { title: "Bogura Potato, Winter Harvest Lot", cropName: "Organic Potato", operatorEmail: "operator7@krishihaat.demo", district: "Bogura", harvestInDays: 14, pricePerKg: 38, deliveryCharge: 50, minOrderKg: 10, totalKg: 2000, availableKg: 1500, status: "open", description: "Freshly dug winter potatoes from Bogura — firm, earthy and ideal for everyday cooking.", image: "/images/design/munshiganj-potatoes.webp" },
  { title: "Munshiganj Cauliflower, Winter Harvest Lot", cropName: "Cauliflower", operatorEmail: "operator7@krishihaat.demo", district: "Munshiganj", harvestInDays: 16, pricePerKg: 55, deliveryCharge: 50, minOrderKg: 5, totalKg: 600, availableKg: 480, status: "open", description: "Firm-headed winter cauliflower, cut to order.", image: "/images/design/cauliflower-illustration.webp" },
  { title: "Bogura Cabbage, Winter Harvest Lot", cropName: "Cabbage", operatorEmail: "operator7@krishihaat.demo", district: "Bogura", harvestInDays: 12, pricePerKg: 42, deliveryCharge: 50, minOrderKg: 5, totalKg: 900, availableKg: 720, status: "open", description: "Compact winter cabbages from Bogura fields.", image: "/images/design/cabbage-illustration.webp" },
  { title: "Dinajpur Carrot, Winter Harvest Lot", cropName: "Carrot", operatorEmail: "operator7@krishihaat.demo", district: "Dinajpur", harvestInDays: 18, pricePerKg: 48, deliveryCharge: 60, minOrderKg: 5, totalKg: 700, availableKg: 560, status: "open", description: "Sweet winter carrots, washed and bunched.", image: "/images/design/carrot-illustration.webp" },
  { title: "Bogura Radish, Winter Harvest Lot", cropName: "Radish", operatorEmail: "operator7@krishihaat.demo", district: "Bogura", harvestInDays: 10, pricePerKg: 35, deliveryCharge: 40, minOrderKg: 5, totalKg: 800, availableKg: 640, status: "open", description: "Crisp winter radish (mula), harvested young and tender.", image: "/images/design/radish-illustration.webp" },
  { title: "Naogaon Chinigura Aromatic Rice", cropName: "Chinigura Aromatic Rice", operatorEmail: "operator4@krishihaat.demo", district: "Naogaon", harvestInDays: 25, pricePerKg: 145, deliveryCharge: 60, minOrderKg: 5, totalKg: 1200, availableKg: 1000, status: "open", description: "Freshly milled fine-grain aromatic Chinigura rice from the Aman harvest.", image: "/images/design/chinigura-rice-sack.webp" },
  { title: "Bogura Dried Chili, Sun-Cured Lot", cropName: "Bogura Dried Chili", operatorEmail: "operator5@krishihaat.demo", district: "Bogura", harvestInDays: 9, pricePerKg: 320, deliveryCharge: 40, minOrderKg: 2, totalKg: 300, availableKg: 210, status: "open", description: "Sun-cured red chilies, dried through the winter season.", image: "/images/design/dried-chilies-market.webp" },
  { title: "Madhupur Pineapple Orchard Lot", cropName: "Madhupur Pineapple", operatorEmail: "operator8@krishihaat.demo", district: "Tangail", harvestInDays: 16, pricePerKg: 95, deliveryCharge: 60, minOrderKg: 5, totalKg: 600, availableKg: 480, status: "open", description: "Winter-ripened Madhupur pineapples, sweet and fragrant.", image: "/images/design/pineapple-crate.webp" },
  { title: "Narsingdi Sagor Kola Banana Harvest", cropName: "Sagor Kola Banana", operatorEmail: "operator6@krishihaat.demo", district: "Narsingdi", harvestInDays: 11, pricePerKg: 65, deliveryCharge: 50, minOrderKg: 5, totalKg: 700, availableKg: 650, status: "open", description: "Fresh Sagor Kola banana bunches, cut to order.", image: "/images/design/banana-basket.webp" },
  { title: "Sundarbans Raw Honey, Khalisha Blossom", cropName: "Sundarbans Raw Honey", operatorEmail: "operator3@krishihaat.demo", district: "Satkhira", harvestInDays: 5, pricePerKg: 950, deliveryCharge: 80, minOrderKg: 1, totalKg: 100, availableKg: 0, status: "open", description: "Raw, unprocessed Sundarbans honey — sold out for this season.", image: "/images/design/sundarbans-honey-jars.webp" },
  { title: "Chandpur Morning Catch Hilsa", cropName: "Padma River Hilsa", operatorEmail: "operator2@krishihaat.demo", district: "Chandpur", harvestInDays: -2, pricePerKg: 1450, deliveryCharge: 100, minOrderKg: 1, totalKg: 300, availableKg: 180, status: "dispatched", description: "Premium Padma hilsa dispatched after morning catch.", image: "/images/design/padma-hilsa-fish.webp" },
  { title: "Munshiganj Organic Potato Harvest", cropName: "Organic Potato", operatorEmail: "operator7@krishihaat.demo", district: "Munshiganj", harvestInDays: -10, pricePerKg: 48, deliveryCharge: 50, minOrderKg: 10, totalKg: 2000, availableKg: 1400, status: "delivered", description: "Freshly dug organic potatoes, delivered.", image: "/images/design/munshiganj-potatoes.webp" },
  { title: "Rajshahi Himsagar Mango, Mid Season", cropName: "Himsagar Mango", operatorEmail: "operator1@krishihaat.demo", district: "Rajshahi", harvestInDays: -170, pricePerKg: 130, deliveryCharge: 60, minOrderKg: 5, totalKg: 800, availableKg: 500, status: "delivered", description: "Mid-season Himsagar lot from the summer harvest, fully delivered.", image: "/images/design/himsagar-mangoes-straw-crate.webp" },
  { title: "Cancelled Mango Trial Lot", cropName: "Himsagar Mango", operatorEmail: "operator1@krishihaat.demo", district: "Chapainawabganj", harvestInDays: 20, pricePerKg: 115, deliveryCharge: 60, minOrderKg: 5, totalKg: 400, availableKg: 400, status: "cancelled", description: "Cancelled showcase lot retained for status coverage.", image: "/images/design/mango-crate.webp" },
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

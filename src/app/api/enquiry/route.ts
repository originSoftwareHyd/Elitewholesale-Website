import { NextResponse } from "next/server";
import { siteConfig } from "@/lib/site";

type EnquiryItem = {
  productName: string;
  variationLabel?: string;
  quantity: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length <= maxLength;
}

function parseItems(value: unknown): EnquiryItem[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    return null;
  }

  const items: EnquiryItem[] = [];
  for (const valueItem of value) {
    if (!isRecord(valueItem)) return null;

    const { productName, variationLabel, quantity } = valueItem;
    if (
      typeof productName !== "string" ||
      productName.trim().length === 0 ||
      productName.length > 200 ||
      (variationLabel !== undefined &&
        (!isBoundedString(variationLabel, 200) || variationLabel.trim().length === 0)) ||
      typeof quantity !== "number" ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > 9999
    ) {
      return null;
    }

    items.push({
      productName: productName.trim(),
      ...(typeof variationLabel === "string" ? { variationLabel: variationLabel.trim() } : {}),
      quantity,
    });
  }

  return items;
}

export async function POST(request: Request) {
  const body = await request.text();
  if (body.length > 20_000) {
    return NextResponse.json({ error: "The enquiry is too large to send." }, { status: 413 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "Invalid enquiry details." }, { status: 400 });
  }

  if (!isRecord(payload)) {
    return NextResponse.json({ error: "Invalid enquiry details." }, { status: 400 });
  }

  const { name, email, phone, notes } = payload;
  const items = parseItems(payload.items);
  if (
    !isBoundedString(name, 120) ||
    name.trim().length === 0 ||
    !isBoundedString(email, 254) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
    !isBoundedString(phone, 40) ||
    !isBoundedString(notes, 2000) ||
    items === null
  ) {
    return NextResponse.json({ error: "Please check your enquiry details and try again." }, { status: 400 });
  }

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.ENQUIRY_FROM_EMAIL;
  if (!apiKey || !from) {
    console.error("[enquiry] RESEND_API_KEY and ENQUIRY_FROM_EMAIL must be configured.");
    return NextResponse.json(
      { error: "Enquiry email is temporarily unavailable. Please try again later." },
      { status: 503 },
    );
  }

  const itemLines = items.map(
    (item) =>
      `- ${item.productName}${item.variationLabel ? ` (${item.variationLabel})` : ""} x${item.quantity}`,
  );
  const text = [
    `Name: ${name.trim()}`,
    `Email: ${email.trim()}`,
    `Phone: ${phone.trim() || "Not provided"}`,
    "",
    "Requested items:",
    ...itemLines,
    "",
    notes.trim() ? `Notes: ${notes.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: siteConfig.enquiryEmails,
        reply_to: email.trim(),
        subject: "New website wholesale enquiry",
        text,
      }),
    });

    if (!response.ok) {
      console.error(`[enquiry] Resend rejected the email request with status ${response.status}.`);
      return NextResponse.json(
        { error: "We couldn't send your enquiry right now. Please try again later." },
        { status: 502 },
      );
    }
  } catch (error) {
    console.error("[enquiry] Unable to reach Resend.", error);
    return NextResponse.json(
      { error: "We couldn't send your enquiry right now. Please try again later." },
      { status: 502 },
    );
  }

  return NextResponse.json({ success: true });
}

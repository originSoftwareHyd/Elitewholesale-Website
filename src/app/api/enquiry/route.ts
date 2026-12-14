import { NextResponse } from "next/server";
import { siteConfig } from "@/lib/site";
import { renderEnquiryEmail, type EnquiryEmailItem } from "@/lib/email-templates";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length <= maxLength;
}

function parseItems(value: unknown): EnquiryEmailItem[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    return null;
  }

  const items: EnquiryEmailItem[] = [];
  for (const valueItem of value) {
    if (!isRecord(valueItem)) return null;

    const { productName, productSlug, variationLabel, image, quantity } = valueItem;
    if (
      typeof productName !== "string" ||
      productName.trim().length === 0 ||
      productName.length > 200 ||
      typeof productSlug !== "string" ||
      !/^[a-z0-9-]{1,200}$/i.test(productSlug) ||
      (variationLabel !== undefined &&
        (!isBoundedString(variationLabel, 200) || variationLabel.trim().length === 0)) ||
      (image !== null && image !== undefined && !isBoundedString(image, 2000)) ||
      typeof quantity !== "number" ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > 9999
    ) {
      return null;
    }

    items.push({
      productName: productName.trim(),
      productSlug,
      variationLabel: typeof variationLabel === "string" ? variationLabel.trim() : null,
      image: typeof image === "string" && image.trim() ? image.trim() : null,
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

  const { name, businessName, city, email, phone, notes } = payload;
  const items = parseItems(payload.items);
  if (
    !isBoundedString(name, 120) ||
    name.trim().length === 0 ||
    !isBoundedString(businessName, 200) ||
    businessName.trim().length === 0 ||
    !isBoundedString(city, 100) ||
    city.trim().length === 0 ||
    !isBoundedString(email, 254) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
    !isBoundedString(phone, 40) ||
    !/^[+()\-.\s\d]{7,40}$/.test(phone.trim()) ||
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

  const { subject, html, text } = renderEnquiryEmail({
    name: name.trim(),
    businessName: businessName.trim(),
    city: city.trim(),
    email: email.trim(),
    phone: phone.trim(),
    notes: notes.trim(),
    items,
  });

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
        subject,
        html,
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

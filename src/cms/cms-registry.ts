// Milestone 6 - the website text an administrator may edit, defined in code.
//
// Only keys listed here can ever be saved or published: anything else is rejected, so the CMS cannot be used to
// put arbitrary content on the site, and the public API can never return a key the website does not know.
// `default` is the text the website ships with today. The website keeps showing its own built-in copy whenever
// the CMS has nothing published for a key (or the CMS cannot be reached), so an empty CMS changes nothing.
// Not editable here, by design: portal screens, forms, status labels, prices, legal logic, links and paths.
//
// Add a key by adding a line; remove a key and any published value for it simply stops being served.

export interface CmsField { label: string; default: string; max: number; multiline?: boolean; group: string }
export interface CmsPageDef { title: string; route: string; fields: Record<string, CmsField> }

const T = 120;  // headings, labels, button text
const S = 300;  // short sentences
const P = 1200; // paragraphs

const f = (group: string, label: string, def: string, max: number, multiline = false): CmsField => ({ group, label, default: def, max, multiline });

export const CMS_PAGES: Record<string, CmsPageDef> = {
  home: {
    title: 'Home page', route: '/',
    fields: {
      'hero.eyebrow': f('Hero', 'Small line above the headline', "Pakistan's agricultural commodities marketplace", T),
      'hero.title': f('Hero', 'Headline', 'Trade agricultural commodities with verified counterparties', S),
      'hero.subtitle': f('Hero', 'Sub-headline', 'Find verified sellers, agree terms, test quality, and arrange transport and storage — all in one platform built for buyers, millers, traders and exporters.', P, true),
      'hero.browseButton': f('Hero', 'Browse button', 'Browse marketplace', T),
      'hero.registerButton': f('Hero', 'Create-account button', 'Create an account', T),
      'trust.1.title': f('Trust blocks', 'Block 1 title', 'Verified sellers', T),
      'trust.1.text': f('Trust blocks', 'Block 1 text', 'Sellers are reviewed and approved by AgriConnect before they can trade.', S),
      'trust.2.title': f('Trust blocks', 'Block 2 title', 'Independent quality testing', T),
      'trust.2.text': f('Trust blocks', 'Block 2 text', 'Book certified laboratories and attach reports to your listing or order.', S),
      'trust.3.title': f('Trust blocks', 'Block 3 title', 'Transparent trading', T),
      'trust.3.text': f('Trust blocks', 'Block 3 text', 'Offers, counter-offers and agreed terms are recorded in one place.', S),
      'trust.4.title': f('Trust blocks', 'Block 4 title', 'Logistics & storage', T),
      'trust.4.text': f('Trust blocks', 'Block 4 text', 'Arrange transport and warehousing, with digital receipts, from the same account.', S),
      'featured.title': f('Featured listings', 'Section title', 'Featured listings', T),
      'featured.subtitle': f('Featured listings', 'Section subtitle', 'Current listings from the marketplace', S),
      'how.title': f('How it works', 'Section title', 'How AgriConnect works', T),
      'how.subtitle': f('How it works', 'Section subtitle', 'From listing to delivery in four steps', S),
      'how.1.title': f('How it works', 'Step 1 title', 'List or browse', T),
      'how.1.text': f('How it works', 'Step 1 text', 'Sellers publish detailed listings with quality specifications. Buyers filter by variety, stage, location and price.', S),
      'how.2.title': f('How it works', 'Step 2 title', 'Negotiate terms', T),
      'how.2.text': f('How it works', 'Step 2 text', 'Make offers and counter-offers. Price, quantity and payment terms are agreed on the record.', S),
      'how.3.title': f('How it works', 'Step 3 title', 'Verify quality', T),
      'how.3.text': f('How it works', 'Step 3 text', 'Book a certified laboratory for moisture, grain size and broken percentage. Reports attach to the order.', S),
      'how.4.title': f('How it works', 'Step 4 title', 'Arrange delivery', T),
      'how.4.text': f('How it works', 'Step 4 text', 'Request quotes from transport providers, accept one, and follow the shipment to delivery.', S),
      'services.1.title': f('Service cards', 'Card 1 title', 'Marketplace', T),
      'services.1.text': f('Service cards', 'Card 1 text', 'Browse verified commodity listings across rice, paddy, wheat, maize and more.', S),
      'services.1.button': f('Service cards', 'Card 1 button', 'Browse marketplace', T),
      'services.2.title': f('Service cards', 'Card 2 title', 'Laboratory testing', T),
      'services.2.text': f('Service cards', 'Card 2 text', 'Moisture, grain length, broken percentage, whiteness and milling yield analysis.', S),
      'services.2.button': f('Service cards', 'Card 2 button', 'Find a laboratory', T),
      'services.3.title': f('Service cards', 'Card 3 title', 'Transport', T),
      'services.3.text': f('Service cards', 'Card 3 text', 'Request quotes from transport providers for your route and track each shipment.', S),
      'services.3.button': f('Service cards', 'Card 3 button', 'Find transporters', T),
      'services.4.title': f('Service cards', 'Card 4 title', 'Warehousing', T),
      'services.4.text': f('Service cards', 'Card 4 text', 'Store commodities in listed warehouses and receive Digital Warehouse Receipts.', S),
      'services.4.button': f('Service cards', 'Card 4 button', 'Browse warehouses', T),
    },
  },
  nav: {
    title: 'Navigation menu', route: '(all pages)',
    fields: {
      'services.testing.label': f('Services menu', 'Laboratory testing - name', 'Laboratory Testing', T),
      'services.testing.desc': f('Services menu', 'Laboratory testing - description', 'Certified quality analysis', T),
      'services.transport.label': f('Services menu', 'Transport - name', 'Transport', T),
      'services.transport.desc': f('Services menu', 'Transport - description', 'Request and track shipments', T),
      'services.warehouse.label': f('Services menu', 'Warehousing - name', 'Warehousing', T),
      'services.warehouse.desc': f('Services menu', 'Warehousing - description', 'Storage and digital receipts', T),
      'services.loans.label': f('Services menu', 'eLoan - name', 'eLoan', T),
      'services.loans.desc': f('Services menu', 'eLoan - description', 'Bank loans against stored goods', T),
      'services.auctions.label': f('Services menu', 'eAuction - name', 'eAuction', T),
      'services.auctions.desc': f('Services menu', 'eAuction - description', 'Live auctions of certified crops', T),
      'services.insurance.label': f('Services menu', 'eInsurance - name', 'eInsurance', T),
      'services.insurance.desc': f('Services menu', 'eInsurance - description', 'Cover for crops, transport and stored goods', T),
      'services.rice.label': f('Services menu', 'Rice Analyzer - name', 'e-Rice Analyzer', T),
      'services.rice.desc': f('Services menu', 'Rice Analyzer - description', 'Indicative rice quality from a photo', T),
    },
  },
  footer: {
    title: 'Footer', route: '(all pages)',
    fields: {
      'tagline': f('Footer', 'Tagline under the logo', "Pakistan's agricultural commodities marketplace for buyers, millers, traders and exporters.", S),
      'location': f('Footer', 'Location line', 'Lahore, Punjab', T),
      'col.marketplace.title': f('Marketplace column', 'Column title', 'Marketplace', T),
      'col.marketplace.1': f('Marketplace column', 'Link 1 label', 'Browse listings', T),
      'col.marketplace.2': f('Marketplace column', 'Link 2 label', 'Rice', T),
      'col.marketplace.3': f('Marketplace column', 'Link 3 label', 'Paddy', T),
      'col.marketplace.4': f('Marketplace column', 'Link 4 label', 'Wheat', T),
      'col.marketplace.5': f('Marketplace column', 'Link 5 label', 'Post a listing', T),
      'col.services.title': f('Services column', 'Column title', 'Services', T),
      'col.services.1': f('Services column', 'Link 1 label', 'Laboratory testing', T),
      'col.services.2': f('Services column', 'Link 2 label', 'Transport', T),
      'col.services.3': f('Services column', 'Link 3 label', 'Warehousing', T),
      'col.support.title': f('Support column', 'Column title', 'Support', T),
      'col.support.1': f('Support column', 'Link 1 label', 'Help centre', T),
      'col.support.2': f('Support column', 'Link 2 label', 'Dispute resolution', T),
      'col.support.3': f('Support column', 'Link 3 label', 'Contact us', T),
      'col.support.4': f('Support column', 'Link 4 label', 'Terms of use', T),
    },
  },
  help: {
    title: 'Help Center page', route: '/help',
    fields: {
      'title': f('Page', 'Page title', 'Help Center', T),
      'intro': f('Page', 'Introduction', 'The basics of trading on AgriConnect.', S),
      'buying.heading': f('Buying', 'Heading', 'Buying', T),
      'buying.text': f('Buying', 'Paragraph', 'Browse the marketplace, open a listing, and send an offer or ask the seller a question. If the seller counters, you can accept or decline the counter price from your dashboard. Once an offer is accepted an order is created.', P, true),
      'selling.heading': f('Selling', 'Heading', 'Selling', T),
      'selling.text': f('Selling', 'Paragraph', 'Register as a seller, complete KYC, and create a listing. New listings are reviewed by our team before they appear in the marketplace.', P, true),
      'notifications.heading': f('Notifications', 'Heading', 'Notifications', T),
      'notifications.text': f('Notifications', 'Paragraph', 'Offers, orders, bookings, quotes and KYC updates appear in the bell at the top of the page.', P, true),
    },
  },
  disputes: {
    title: 'Dispute Resolution page', route: '/disputes',
    fields: {
      'title': f('Page', 'Page title', 'Dispute Resolution', T),
      'intro': f('Page', 'Introduction', "What to do when an order doesn't go as agreed.", S),
      'step1.heading': f('Steps', 'Step 1 heading', '1. Raise it on the order', T),
      'step1.text': f('Steps', 'Step 1 paragraph', 'Open the order from your dashboard and use the dispute option, describing what went wrong. The other party is notified.', P, true),
      'step2.heading': f('Steps', 'Step 2 heading', '2. Platform review', T),
      'step2.text': f('Steps', 'Step 2 paragraph', 'An administrator reviews the order history, messages and any documents attached, and records a resolution. Every resolution is logged.', P, true),
      'step3.heading': f('Steps', 'Step 3 heading', '3. Outcome', T),
      'step3.text': f('Steps', 'Step 3 paragraph', 'The resolution is shown on the order and both parties are notified. AgriConnect is a marketplace; payment between buyer and seller happens outside the platform, so a resolution is a platform decision on the order status, not a bank transfer.', P, true),
    },
  },
  contact: {
    title: 'Contact Us page', route: '/contact',
    fields: {
      'title': f('Page', 'Page title', 'Contact Us', T),
      'intro': f('Page', 'Introduction', "We're a small team based in Lahore, Punjab.", S),
      'kyc': f('Page', 'KYC paragraph', 'For KYC questions, check the status and notes on your Account page.', P, true),
    },
  },
  terms: {
    title: 'Terms of Use page', route: '/terms',
    fields: {
      'title': f('Page', 'Page title', 'Terms of Use', T),
      'intro': f('Page', 'Introduction', 'A plain-language summary of how the platform works.', S),
      'who.heading': f('Sections', 'Who can use it - heading', 'Who can use it', T),
      'who.text': f('Sections', 'Who can use it - paragraph', 'Sellers, buyers and service providers must register and complete identity (KYC) verification before listing or transacting.', P, true),
      'listings.heading': f('Sections', 'Listings and trades - heading', 'Listings and trades', T),
      'listings.text': f('Sections', 'Listings and trades - paragraph', 'Sellers are responsible for the accuracy of their listings, including quantity and quality details. Offers and orders are agreements between buyer and seller.', P, true),
      'fees.heading': f('Sections', 'Fees - heading', 'Fees', T),
      'fees.text': f('Sections', 'Fees - paragraph', 'The platform fee, where applicable, is shown on the order before you confirm it.', P, true),
      'providers.heading': f('Sections', 'Service providers - heading', 'Service providers', T),
      'providers.text': f('Sections', 'Service providers - paragraph', 'Labs, transporters and warehouses are independent businesses. Their prices and terms are theirs; a quote you accept is binding on the terms shown.', P, true),
      'conduct.heading': f('Sections', 'Conduct - heading', 'Conduct', T),
      'conduct.text': f('Sections', 'Conduct - paragraph', 'Fraudulent listings, false documents or abuse of other users may lead to removal and account suspension.', P, true),
      'disclaimer': f('Sections', 'Closing note', 'This summary is not a substitute for the full legal terms.', S),
    },
  },
};

export const CMS_PAGE_KEYS = Object.keys(CMS_PAGES);
export const isCmsPage = (key: string): boolean => Object.prototype.hasOwnProperty.call(CMS_PAGES, key);

import { z } from "zod";
import type { EndpointDef } from "../types.js";
import { withSourceList } from "../../graph/source.js";

/**
 * The signed-in user's OWN saved Outlook (Exchange) contacts - the personal
 * address book that also syncs to their phone. This is NOT the company
 * directory: colleagues found by search-people / search-users exist in Entra
 * whether or not the user saved them as a contact.
 */

const CONTACT_LIST_SELECT =
  "id,displayName,givenName,surname,nickName,companyName,jobTitle,department,emailAddresses,mobilePhone,businessPhones,homePhones,parentFolderId,categories,lastModifiedDateTime";

const FOLDER_SELECT = "id,displayName,parentFolderId";

/** Upper bound of contacts scanned by one search-contacts call. */
const SEARCH_SCAN_LIMIT = 5000;

/** Lower-case and strip diacritics, so "kovacs" finds "Kovács" and "toth" finds "Tóth". */
export function foldText(s: unknown): string {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function digits(s: unknown): string {
  return String(s ?? "").replace(/\D/g, "");
}

/** Everything a contact can be found by, folded to one searchable string. */
export function contactHaystack(c: Record<string, any>): string {
  const emails = Array.isArray(c.emailAddresses) ? c.emailAddresses.flatMap((e: any) => [e?.address, e?.name]) : [];
  return foldText(
    [c.displayName, c.givenName, c.surname, c.nickName, c.companyName, c.jobTitle, c.department, ...emails]
      .filter(Boolean)
      .join(" ")
  );
}

function contactPhones(c: Record<string, any>): string[] {
  return [c.mobilePhone, ...(Array.isArray(c.businessPhones) ? c.businessPhones : []), ...(Array.isArray(c.homePhones) ? c.homePhones : [])]
    .map(digits)
    .filter(Boolean);
}

/**
 * Every whitespace-separated term of the query must occur somewhere in the contact
 * (any order, accent- and case-insensitive). A term of 6+ digits is matched against
 * the phone numbers by its last 9 digits, so "+36 30 123 4567" finds "06301234567".
 */
export function matchesContact(c: Record<string, any>, query: string): boolean {
  const terms = foldText(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return false;
  const hay = contactHaystack(c);
  const phones = contactPhones(c);
  return terms.every((t) => {
    if (hay.includes(t)) return true;
    const d = digits(t);
    if (d.length < 6) return false;
    const tail = d.slice(-9);
    return phones.some((p) => p.includes(tail));
  });
}

export const contactsEndpoints: EndpointDef[] = [
  {
    name: "search-contacts",
    description:
      "Find a person in the signed-in user's OWN saved Outlook (Exchange) contacts by name, nickname, company, email or phone number. " +
      "Accent- and case-insensitive; every word of the query must match (\"kovacs evelin\" finds \"Kovács Evelin\"); use a short fragment for nicknames (\"kovacs ev\" rather than \"kovacs evi\"). " +
      "This is the personal address book that syncs to the user's phone - NOT the company directory. An empty result means the person is not saved as a contact, " +
      "even if search-people / search-users finds them as a colleague. Searches the default Contacts folder; pass folderId (from list-contact-folders) for another folder.",
    toolset: "contacts",
    scopes: ["Contacts.Read"],
    method: "GET",
    path: "/me/contacts",
    resourceType: "contact",
    extraInput: {
      query: z.string().min(2).describe('Name, nickname, company, email or phone fragment, e.g. "Kovács Ev" or "301234567"'),
      folderId: z.string().optional().describe("Contact folder id (from list-contact-folders). Default: the default Contacts folder."),
      maxItems: z.number().int().min(1).max(200).optional().describe("Maximum matches to return (default 25)"),
    },
    handler: async (args, ctx) => {
      const path = args.folderId ? `/me/contactFolders/${encodeURIComponent(String(args.folderId))}/contacts` : "/me/contacts";
      const paged = await ctx.graph.getPaged(path, { $select: CONTACT_LIST_SELECT, $orderby: "displayName", $top: "100" }, SEARCH_SCAN_LIMIT);
      const limit = Number(args.maxItems) || 25;
      const matches = (paged.items as Record<string, any>[]).filter((c) => matchesContact(c, String(args.query)));
      return {
        query: args.query,
        scanned: paged.count,
        count: Math.min(matches.length, limit),
        totalMatches: matches.length,
        ...(paged.truncated
          ? { note: `Only the first ${paged.count} contacts of this folder were scanned; narrow with list-contacts and a $filter if the person is not here.` }
          : {}),
        ...(matches.length === 0
          ? {
              hint: "No saved contact matches. The person may still exist in the company directory (search-people / search-users) or in another contact folder (list-contact-folders).",
            }
          : {}),
        items: withSourceList(matches.slice(0, limit), "contact"),
      };
    },
  },
  {
    name: "list-contacts",
    description:
      "List the signed-in user's own saved Outlook contacts (default Contacts folder), sorted by name. " +
      "$filter examples: \"startswith(displayName,'Kov')\", \"emailAddresses/any(a:a/address eq 'valaki@ceg.hu')\", \"companyName eq 'Alpha-Vet'\". " +
      "For finding one person by name prefer search-contacts (accent-insensitive).",
    toolset: "contacts",
    scopes: ["Contacts.Read"],
    method: "GET",
    path: "/me/contacts",
    resourceType: "contact",
    paginated: true,
    defaultSelect: CONTACT_LIST_SELECT,
    defaultOrderby: "displayName",
    query: { filter: true, orderby: true, select: true },
    sourceType: "contact",
  },
  {
    name: "get-contact",
    description: "Get one saved Outlook contact with every field (all phones and emails, addresses, birthday, notes).",
    toolset: "contacts",
    scopes: ["Contacts.Read"],
    method: "GET",
    path: "/me/contacts/{contactId}",
    pathParamDescriptions: { contactId: "Contact id (from search-contacts or list-contacts)" },
    resourceType: "contact",
    query: { select: true },
    sourceType: "contact",
  },
  {
    name: "list-contact-folders",
    description: "List the signed-in user's contact folders (besides the default Contacts folder).",
    toolset: "contacts",
    scopes: ["Contacts.Read"],
    method: "GET",
    path: "/me/contactFolders",
    resourceType: "contactFolder",
    paginated: true,
    defaultSelect: FOLDER_SELECT,
  },
  {
    name: "list-contact-folder-contacts",
    description: "List the saved contacts inside one contact folder, sorted by name. Same $filter options as list-contacts.",
    toolset: "contacts",
    scopes: ["Contacts.Read"],
    method: "GET",
    path: "/me/contactFolders/{folderId}/contacts",
    pathParamDescriptions: { folderId: "Contact folder id (from list-contact-folders)" },
    resourceType: "contact",
    paginated: true,
    defaultSelect: CONTACT_LIST_SELECT,
    defaultOrderby: "displayName",
    query: { filter: true, orderby: true, select: true },
    sourceType: "contact",
  },
];

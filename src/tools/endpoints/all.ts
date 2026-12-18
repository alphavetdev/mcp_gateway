import type { EndpointDef } from "../types.js";
import { mailEndpoints } from "./mail.js";
import { mailWriteEndpoints } from "./mailWrite.js";
import { imapEndpoints, imapWriteEndpoints } from "./imap.js";
import { fileserverEndpoints, fileserverWriteEndpoints } from "./fileserver.js";
import { calendarEndpoints } from "./calendar.js";
import { calendarWriteEndpoints, calendarDeleteEndpoints } from "./calendarWrite.js";
import { availabilityEndpoints } from "./availability.js";
import { teamsWriteEndpoints } from "./teamsWrite.js";
import { teamsEndpoints } from "./teams.js";
import { meetingsEndpoints } from "./meetings.js";
import { meetingsOrgEndpoints } from "./meetingsOrg.js";
import { onenoteEndpoints } from "./onenote.js";
import { sharepointEndpoints } from "./sharepoint.js";
import { onedriveEndpoints } from "./onedrive.js";
import { loopEndpoints } from "./loop.js";
import { searchEndpoints } from "./search.js";
import { contactsEndpoints } from "./contacts.js";
import { usersEndpoints } from "./users.js";
import { groupsEndpoints } from "./groups.js";
import { accessReportEndpoints } from "./accessReport.js";
import { vectorySqlEndpoints } from "./vectorySql.js";
import { salesforceEndpoints } from "./salesforce.js";
import { salesforceWriteEndpoints } from "./salesforceWrite.js";
import { gatewayEndpoints } from "./gateway.js";

/** The complete AV MCP Gateway v1 tool matrix (Salesforce is optional - see registry.isToolEnabled). */
export const allEndpoints: EndpointDef[] = [
  ...gatewayEndpoints,
  ...mailEndpoints,
  ...mailWriteEndpoints,
  ...imapEndpoints,
  ...imapWriteEndpoints,
  ...fileserverEndpoints,
  ...fileserverWriteEndpoints,
  ...calendarEndpoints,
  ...availabilityEndpoints,
  ...calendarWriteEndpoints,
  ...calendarDeleteEndpoints,
  ...teamsEndpoints,
  ...teamsWriteEndpoints,
  ...meetingsEndpoints,
  ...meetingsOrgEndpoints,
  ...onenoteEndpoints,
  ...sharepointEndpoints,
  ...onedriveEndpoints,
  ...loopEndpoints,
  ...searchEndpoints,
  ...contactsEndpoints,
  ...usersEndpoints,
  ...groupsEndpoints,
  ...accessReportEndpoints,
  ...vectorySqlEndpoints,
  ...salesforceEndpoints,
  ...salesforceWriteEndpoints,
];

const names = new Set<string>();
for (const def of allEndpoints) {
  if (names.has(def.name)) throw new Error(`Duplicate tool name in endpoint matrix: ${def.name}`);
  names.add(def.name);
}

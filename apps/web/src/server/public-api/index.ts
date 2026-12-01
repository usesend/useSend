import { getApp } from "./hono";
import getDomains from "./api/domains/get-domains";
import sendEmail from "./api/emails/send-email";
import getEmail from "./api/emails/get-email";
import listEmails from "./api/emails/list-emails";
import addContact from "./api/contacts/add-contact";
import updateContactInfo from "./api/contacts/update-contact";
import getContact from "./api/contacts/get-contact";
import updateEmailScheduledAt from "./api/emails/update-email";
import cancelScheduledEmail from "./api/emails/cancel-email";
import getContacts from "./api/contacts/get-contacts";
import upsertContact from "./api/contacts/upsert-contact";
import createDomain from "./api/domains/create-domain";
import deleteContact from "./api/contacts/delete-contact";
import verifyDomain from "./api/domains/verify-domain";
import getDomain from "./api/domains/get-domain";
import deleteDomain from "./api/domains/delete-domain";
import sendBatch from "./api/emails/batch-email";
import createCampaign from "./api/campaigns/create-campaign";
import getCampaign from "./api/campaigns/get-campaign";
import deleteCampaignHandle from "./api/campaigns/delete-campaign";
import getCampaigns from "./api/campaigns/get-campaigns";
import scheduleCampaign from "./api/campaigns/schedule-campaign";
import pauseCampaignHandle from "./api/campaigns/pause-campaign";
import resumeCampaignHandle from "./api/campaigns/resume-campaign";
import getContactBooks from "./api/contacts/get-contact-books";
import createContactBook from "./api/contacts/create-contact-book";
import getContactBook from "./api/contacts/get-contact-book";
import updateContactBook from "./api/contacts/update-contact-book";
import deleteContactBook from "./api/contacts/delete-contact-book";
import emailTimeSeries from "./api/analytics/email-time-series";
import reputationMetricsData from "./api/analytics/reputation-metrics-data";
import bulkAddContactsHandle from "./api/contacts/bulk-add-contacts";
import bulkDeleteContacts from "./api/contacts/bulk-delete-contacts";
import getTemplates from "./api/templates/get-templates";
import createTemplate from "./api/templates/create-template";
import getTemplate from "./api/templates/get-template";
import updateTemplate from "./api/templates/update-template";
import deleteTemplate from "./api/templates/delete-template";
import getInboundEmails from "./api/inbound/get-inbound-emails";
import getInboundEmail from "./api/inbound/get-inbound-email";
import getInboundAttachment from "./api/inbound/get-inbound-attachment";


export const app = getApp();

/**Domain related APIs */
getDomains(app);
createDomain(app);
verifyDomain(app);
getDomain(app);
deleteDomain(app);

/**Email related APIs */
getEmail(app);
listEmails(app);
sendEmail(app);
sendBatch(app);
updateEmailScheduledAt(app);
cancelScheduledEmail(app);

/**Contact related APIs */
addContact(app);
updateContactInfo(app);
getContact(app);
getContacts(app);
upsertContact(app);
deleteContact(app);
bulkAddContactsHandle(app);
bulkDeleteContacts(app);

/**Contact Book related APIs */
getContactBooks(app);
createContactBook(app);
getContactBook(app);
updateContactBook(app);
deleteContactBook(app);

/**Campaign related APIs */
createCampaign(app);
getCampaign(app);
getCampaigns(app);
scheduleCampaign(app);
pauseCampaignHandle(app);
resumeCampaignHandle(app);
deleteCampaignHandle(app);

/**Analytics related APIs */
emailTimeSeries(app);
reputationMetricsData(app);

/**Template related APIs */
getTemplates(app);
createTemplate(app);
getTemplate(app);
updateTemplate(app);
deleteTemplate(app);

/**Inbound (received) email APIs */
getInboundEmails(app);
getInboundEmail(app);
getInboundAttachment(app);

export default app;

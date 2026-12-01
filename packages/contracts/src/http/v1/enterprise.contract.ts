import { z } from 'zod';
import {
  defineEndpointContract,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
} from '../../common/endpoint.js';
export const ENTERPRISE_COMPANY_SIZES = ['1-10', '11-50', '51-200', '201-1000', '1001+'] as const;
export const ENTERPRISE_USER_COUNTS = ['1-10', '11-50', '51-200', '201+'] as const;
export const ENTERPRISE_INQUIRY_INPUT_SCHEMA = z
  .object({
    submissionId: z.string().uuid(),
    workEmail: z.string().trim().toLowerCase().min(1).max(254).email(),
    companyName: z.string().trim().min(1).max(200),
    companySize: z.enum(ENTERPRISE_COMPANY_SIZES),
    expectedUsers: z.enum(ENTERPRISE_USER_COUNTS),
    jobTitle: z.string().trim().min(1).max(200),
    message: z.string().trim().max(5000),
    locale: z.enum(['zh-CN', 'zh-TW', 'en-US']),
  })
  .strict();
export const ENTERPRISE_INQUIRY_SCHEMA = ENTERPRISE_INQUIRY_INPUT_SCHEMA.omit({
  submissionId: true,
})
  .extend({
    id: z.string().uuid(),
    createdAt: z.string().datetime(),
  })
  .strip();
export type EnterpriseInquiryInput = z.infer<typeof ENTERPRISE_INQUIRY_INPUT_SCHEMA>;
export type EnterpriseInquiry = z.infer<typeof ENTERPRISE_INQUIRY_SCHEMA>;
export const CREATE_ENTERPRISE_INQUIRY_ENDPOINT = {
  key: 'enterprise.inquiries.create',
  method: 'POST',
  path: '/v1/enterprise-inquiries',
  auth: 'public',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.text,
  summary: '提交企业咨询。',
} as const satisfies EndpointMeta;
export const GET_ADMIN_ENTERPRISE_INQUIRIES_ENDPOINT = {
  key: 'admin.enterprise.inquiries.get',
  method: 'GET',
  path: '/v1/admin/enterprise-inquiries',
  auth: 'admin-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '分页搜索企业咨询。',
} as const satisfies EndpointMeta;
export const ENTERPRISE_INQUIRIES_QUERY_SCHEMA = z
  .object({
    page: z.coerce.number().int().min(1).max(1000000).optional(),
    pageSize: z.coerce.number().int().min(1).max(100).optional(),
    search: z.string().trim().max(200).optional(),
  })
  .strict();
export const createEnterpriseInquiryContract = defineEndpointContract({
  meta: CREATE_ENTERPRISE_INQUIRY_ENDPOINT,
  request: z.object({ body: ENTERPRISE_INQUIRY_INPUT_SCHEMA }).strict(),
  response: z.object({ accepted: z.literal(true) }),
});
export const getAdminEnterpriseInquiriesContract = defineEndpointContract({
  meta: GET_ADMIN_ENTERPRISE_INQUIRIES_ENDPOINT,
  request: z.object({ query: ENTERPRISE_INQUIRIES_QUERY_SCHEMA.optional() }).strict(),
  response: z.object({
    items: z.array(ENTERPRISE_INQUIRY_SCHEMA),
    totalItems: z.number().int().min(0),
    page: z.number().int().min(1).max(1000000),
    pageSize: z.number().int().min(1).max(100),
  }),
});
export type EnterpriseInquiriesQuery = z.infer<typeof ENTERPRISE_INQUIRIES_QUERY_SCHEMA>;
export type EnterpriseInquiriesResponse = z.infer<
  typeof getAdminEnterpriseInquiriesContract.response
>;

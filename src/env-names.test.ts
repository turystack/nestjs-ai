import { describeEnvNamesInDocs } from '@turystack/nestjs-config/testing'

describeEnvNamesInDocs({
	projectOwned: [
		'BLOG_REVIEWER_MODEL',
		'BLOG_WRITER_MODEL',
		'REVIEWER_MODEL',
		'WRITER_MODEL',
	],
	testFileUrl: import.meta.url,
})

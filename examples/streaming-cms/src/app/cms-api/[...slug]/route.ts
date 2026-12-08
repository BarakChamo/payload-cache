import config from '@payload-config'
import { createApiRoute } from 'payload-cache/next'

// The catalogue API the frontend reads through payload-cache/remote. Each answer lists its cache
// tags in X-Payload-Cache-Tags and carries an ETag (a repeat request with a matching If-None-Match
// gets a 304 without a body). Answers are private: no CDN keeps them.
//
// It serves only collections with read.http or read.users (shows and episodes here); viewers and
// watched rows are refused. No `store`: the frontend caches the pages itself and asks again only
// when an entry is refreshed, so remembering ETags here would save little and add a transport.
//
//   /cms-api/shows?sort=title&depth=0
//   /cms-api/episodes?where[show][equals]=1&sort=number&depth=0
export const GET = createApiRoute({ config })

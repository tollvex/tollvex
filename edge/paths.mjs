/** "/market/$d$slug/__PAGE__" -> "seg~market~~d~slug~__PAGE__": one flat, URL-safe file name per prefetch segment. */
export const segmentFile = (segment) => `seg${segment.replace(/[^\w-]/g, "~")}`;

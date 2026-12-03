# 50 Free API Integrations for an AI Agent Marketplace

> Prepared as a research and implementation shortlist for a marketplace
> inspired by OpenAny.\
> Important: "Free" means a provider has offered a free tier, free
> quota, demo plan, or public endpoint at the time this list was
> assembled. It does **not** mean unlimited usage, permanent free
> access, or automatic permission to resell/redistribute the API.

## Instructions for implementation

-   Treat each provider as an **integration candidate**, not as an API
    that is already approved for commercial resale.
-   Verify current pricing, rate limits, authentication requirements,
    attribution rules, data licensing, and commercial-use terms before
    publishing a listing.
-   Never expose provider API keys in frontend code, browser bundles,
    public repositories, or client-side configuration.
-   Store credentials server-side in an encrypted secrets manager. Use
    per-provider quota tracking, rate limiting, request logging, and
    failure handling.
-   Do not rotate accounts or create multiple keys to bypass provider
    quotas.
-   Clearly distinguish provider free-tier usage from any price charged
    to marketplace customers.
-   Some entries are public APIs that may not require an API key. Do not
    invent a key requirement where none exists.
-   Availability and free-tier terms can change; re-check the official
    links before implementation.

## 1. AI Models & Inference

  ---------------------------------------------------------------------------------------------------------------------
                 \# Provider           Official URL                                    Main            Access / notes
                                                                                       capabilities    
  ----------------- ------------------ ----------------------------------------------- --------------- ----------------
                  1 Google AI Studio / https://aistudio.google.com/                    LLM, multimodal Free usage tier
                    Gemini API                                                         input, vision,  for eligible
                                                                                       structured      models and
                                                                                       output          regions;
                                                                                                       model-specific
                                                                                                       limits apply.

                  2 GroqCloud          https://console.groq.com/                       Fast LLM        Free developer
                                                                                       inference,      access with rate
                                                                                       transcription   and usage
                                                                                       and related AI  limits; model
                                                                                       workloads       availability
                                                                                                       varies.

                  3 OpenRouter         https://openrouter.ai/                          Unified access  Some
                                                                                       to multiple     models/routes
                                                                                       model providers may be free; not
                                                                                                       every model is
                                                                                                       free.

                  4 Cerebras Inference https://cloud.cerebras.ai/                      High-speed LLM  Free developer
                                                                                       inference       access may be
                                                                                                       available
                                                                                                       subject to
                                                                                                       current limits
                                                                                                       and eligibility.

                  5 NVIDIA NIM /       https://build.nvidia.com/                       Hosted AI model Free hosted
                    build.nvidia.com                                                   APIs and        trial/API access
                                                                                       inference demos may have limits;
                                                                                                       check current
                                                                                                       terms and
                                                                                                       availability.

                  6 Cloudflare Workers https://developers.cloudflare.com/workers-ai/   LLMs,           Included usage
                    AI                                                                 embeddings,     allowance / free
                                                                                       image and other allocation
                                                                                       AI models       depends on
                                                                                                       Cloudflare plan
                                                                                                       and current
                                                                                                       pricing.
  ---------------------------------------------------------------------------------------------------------------------

## 2. Crypto & Market Data

  --------------------------------------------------------------------------------------------------------
                 \# Provider        Official URL                            Main            Access / notes
                                                                            capabilities    
  ----------------- --------------- --------------------------------------- --------------- --------------
                  7 CoinGecko API   https://www.coingecko.com/en/api        Crypto prices,  Demo/free plan
                                                                            market cap,     with monthly
                                                                            volume,         and per-minute
                                                                            metadata        limits;
                                                                                            commercial
                                                                                            terms differ
                                                                                            by plan.

                  8 CoinPaprika API https://coinpaprika.com/api/            Crypto market   Free API
                                                                            data, tickers,  access is
                                                                            exchanges and   available with
                                                                            metadata        limits; check
                                                                                            endpoint and
                                                                                            usage
                                                                                            conditions.

                  9 DexScreener API https://docs.dexscreener.com/           DEX pairs,      Public API
                                                                            token pairs,    endpoints with
                                                                            liquidity,      documented
                                                                            volume and      rate limits;
                                                                            price data      no general
                                                                                            paid key
                                                                                            requirement
                                                                                            for many
                                                                                            endpoints.

                 10 GeckoTerminal   https://api.geckoterminal.com/docs/     DEX pools,      Public API
                    API                                                     token data and  access; rate
                                                                            OHLCV           limits and
                                                                                            availability
                                                                                            apply.

                 11 DeFiLlama API   https://defillama.com/docs/api          DeFi protocol   Many endpoints
                                                                            TVL, chains,    are publicly
                                                                            yields and      accessible;
                                                                            related data    some
                                                                                            advanced/pro
                                                                                            endpoints may
                                                                                            be paid.

                 12 Alpha Vantage   https://www.alphavantage.co/            Stocks, forex,  Free API key
                                                                            indicators and  with strict
                                                                            market data     request
                                                                                            limits;
                                                                                            premium plans
                                                                                            available.

                 13 FRED API        https://fred.stlouisfed.org/docs/api/   Macroeconomic   Free API key;
                                                                            and financial   observe FRED
                                                                            time-series     and underlying
                                                                            data            data-source
                                                                                            terms.

                 14 Frankfurter     https://www.frankfurter.app/            Foreign         Public
                                                                            exchange        endpoint,
                                                                            reference rates generally no
                                                                                            API key
                                                                                            required; not
                                                                                            intended as a
                                                                                            real-time
                                                                                            trading feed.
  --------------------------------------------------------------------------------------------------------

## 3. Blockchain & On-chain

  -----------------------------------------------------------------------------------------------------
                 \# Provider      Official URL                   Main capabilities Access / notes
  ----------------- ------------- ------------------------------ ----------------- --------------------
                 15 Alchemy       https://www.alchemy.com/       EVM RPC,          Free developer
                                                                 blockchain data,  plan/allowance with
                                                                 NFT and token     compute-unit limits;
                                                                 APIs              supported chains
                                                                                   vary.

                 16 Infura        https://www.infura.io/         Ethereum and      Free developer tier
                                                                 supported-chain   may be available;
                                                                 RPC access        request and plan
                                                                                   limits apply.

                 17 Helius        https://www.helius.dev/        Solana RPC,       Free developer tier
                                                                 enhanced          with usage limits;
                                                                 transactions and  endpoint
                                                                 webhooks          availability varies
                                                                                   by plan.

                 18 Etherscan     https://etherscan.io/apis      Ethereum explorer Free API tier/key
                                                                 data,             with
                                                                 transactions,     endpoint-specific
                                                                 contracts and     limits.
                                                                 logs              

                 19 GoPlus        https://gopluslabs.io/         Token security,   Free access is
                    Security                                     contract risk and offered for
                                                                 address security  supported APIs
                                                                 data              subject to limits
                                                                                   and terms.

                 20 Blockscout    https://docs.blockscout.com/   Block explorer    Public instances and
                                                                 APIs,             APIs may be
                                                                 transactions,     available; limits
                                                                 contracts and     depend on the
                                                                 chain data        instance/operator.

                 21 Solscan       https://docs.solscan.io/       Solana accounts,  API access and free
                                                                 transactions,     allowance depend on
                                                                 tokens and        current plan and
                                                                 analytics         endpoint.
  -----------------------------------------------------------------------------------------------------

## 4. Search, Web & Research

  ----------------------------------------------------------------------------------------------------------------
                 \# Provider      Official URL                                   Main            Access / notes
                                                                                 capabilities    
  ----------------- ------------- ---------------------------------------------- --------------- -----------------
                 22 Tavily        https://tavily.com/                            Search and web  Free monthly
                                                                                 research        credit allowance
                                                                                 optimized for   may be available;
                                                                                 AI agents       usage limits
                                                                                                 apply.

                 23 Exa           https://exa.ai/                                Semantic        Free
                                                                                 search, web     credits/trial may
                                                                                 discovery and   be available;
                                                                                 content         confirm whether
                                                                                 retrieval       ongoing free
                                                                                                 usage is offered.

                 24 GitHub REST   https://docs.github.com/en/rest                Repositories,   Public
                    API                                                          commits,        unauthenticated
                                                                                 issues, users   access has low
                                                                                 and developer   limits;
                                                                                 activity        authenticated
                                                                                                 access has higher
                                                                                                 limits.

                 25 MediaWiki API https://www.mediawiki.org/wiki/API:Main_page   Wikipedia and   Public API;
                                                                                 other MediaWiki follow Wikimedia
                                                                                 content         usage policies,
                                                                                 retrieval       etiquette and
                                                                                                 rate guidance.

                 26 Hacker News   https://github.com/HackerNews/API              Stories,        Public API, no
                    API                                                          comments, users API key generally
                                                                                 and public      required.
                                                                                 discussion data 

                 27 OpenAlex API  https://docs.openalex.org/                     Scholarly       Public API
                                                                                 works, authors, access; API
                                                                                 institutions    key/polite-pool
                                                                                 and citations   requirements and
                                                                                                 limits may
                                                                                                 change.
  ----------------------------------------------------------------------------------------------------------------

## 5. Data, Location & Geography

  ----------------------------------------------------------------------------------------------------------
                 \# Provider           Official URL                     Main            Access / notes
                                                                        capabilities    
  ----------------- ------------------ -------------------------------- --------------- --------------------
                 28 Open-Meteo         https://open-meteo.com/          Weather         Free for qualifying
                                                                        forecasts,      non-commercial use;
                                                                        historical      commercial use may
                                                                        weather and     require a paid plan.
                                                                        climate data    

                 29 OpenWeather        https://openweathermap.org/api   Current         Free plan for
                                                                        weather,        selected
                                                                        forecasts and   products/endpoints
                                                                        related weather with limits; API key
                                                                        data            required.

                 30 WeatherAPI         https://www.weatherapi.com/      Weather,        Free plan with
                                                                        forecast,       request limits;
                                                                        astronomy and   review plan
                                                                        location lookup restrictions.

                 31 Geoapify           https://www.geoapify.com/        Geocoding,      Free daily credits;
                                                                        places, routing attribution and
                                                                        and map-related commercial-use
                                                                        APIs            conditions apply.

                 32 openrouteservice   https://openrouteservice.org/    Routing,        Free API key with
                                                                        directions,     service-specific
                                                                        isochrones and  quotas and
                                                                        geospatial      restrictions.
                                                                        services        

                 33 Nominatim          https://nominatim.org/           OpenStreetMap   Public service has a
                                                                        geocoding and   strict usage policy
                                                                        reverse         and rate limit;
                                                                        geocoding       self-hosting is an
                                                                                        option.
  ----------------------------------------------------------------------------------------------------------

## 6. Social, News & Public Information

  ----------------------------------------------------------------------------------------------------------
                 \# Provider      Official URL                          Main           Access / notes
                                                                        capabilities   
  ----------------- ------------- ------------------------------------- -------------- ---------------------
                 34 GNews         https://gnews.io/                     News search    Free API plan with
                                                                        and article    limits; check
                                                                        metadata       attribution and
                                                                                       redistribution rules.

                 35 NewsAPI       https://newsapi.org/                  News article   Free Developer plan
                                                                        search and     is for
                                                                        headlines      development/testing
                                                                                       and is not
                                                                                       automatically
                                                                                       suitable for
                                                                                       production or
                                                                                       commercial use.

                 36 Reddit API    https://www.reddit.com/dev/api/       Posts,         API access is subject
                                                                        comments,      to Reddit policies,
                                                                        communities    rate limits and
                                                                        and            commercial-use
                                                                        user-facing    approval/terms.
                                                                        public data    

                 37 Google Books  https://developers.google.com/books   Book search,   Public API with
                    API                                                 metadata and   quotas; Google API
                                                                        volumes        terms apply.

                 38 NASA APIs     https://api.nasa.gov/                 Astronomy,     Free API key and
                                                                        imagery, Earth public endpoints with
                                                                        and space      rate limits;
                                                                        datasets       individual datasets
                                                                                       may have separate
                                                                                       terms.
  ----------------------------------------------------------------------------------------------------------

## 7. Developer Tools, Storage & Communication

  ---------------------------------------------------------------------------------------------------------------
                 \# Provider      Official URL                                Main capabilities Access / notes
  ----------------- ------------- ------------------------------------------- ----------------- -----------------
                 39 Supabase      https://supabase.com/                       Postgres          Free project tier
                                                                              database,         with resource
                                                                              authentication,   limits; suitable
                                                                              storage and edge  for development
                                                                              functions         and small
                                                                                                workloads within
                                                                                                plan limits.

                 40 Firebase      https://firebase.google.com/                Authentication,   Spark free plan
                                                                              database, storage for eligible
                                                                              and app           services;
                                                                              infrastructure    billing-enabled
                                                                                                services and
                                                                                                quotas differ.

                 41 Resend        https://resend.com/                         Transactional     Free plan with
                                                                              email API         sending limits
                                                                                                and domain
                                                                                                requirements.

                 42 Telegram Bot  https://core.telegram.org/bots/api          Bot messaging,    Bot API is free
                    API                                                       updates, files    to use subject to
                                                                              and interactions  Telegram limits
                                                                                                and policies; no
                                                                                                paid API key.

                 43 Discord API   https://discord.com/developers/docs/intro   Bots, guilds,     Developer API is
                                                                              messages and      available without
                                                                              community         a usage
                                                                              integrations      subscription;
                                                                                                platform rate
                                                                                                limits and
                                                                                                policies apply.

                 44 Cloudflare    https://developers.cloudflare.com/api/      DNS, zones,       API access itself
                    APIs                                                      Workers and       is not a blanket
                                                                              infrastructure    free service;
                                                                              management        individual
                                                                                                products and
                                                                                                account plans
                                                                                                have different
                                                                                                free allowances.
  ---------------------------------------------------------------------------------------------------------------

## 8. Image, OCR & Utilities

  ----------------------------------------------------------------------------------------------------------------
                 \# Provider      Official URL                        Main           Access / notes
                                                                      capabilities   
  ----------------- ------------- ----------------------------------- -------------- -----------------------------
                 45 OCR.space     https://ocr.space/ocrapi            OCR, image/PDF Free API key and request
                                                                      text           limits; file and usage
                                                                      extraction     restrictions apply.

                 46 TMDB          https://developer.themoviedb.org/   Movie and TV   Developer API access is
                                                                      metadata,      available subject to
                                                                      images and     approval, attribution and
                                                                      discovery      non-commercial/approved-use
                                                                                     terms.

                 47 OMDb          https://www.omdbapi.com/            Movie and TV   Free API key has a daily
                                                                      metadata       request allowance; verify
                                                                                     current limits.

                 48 PokéAPI       https://pokeapi.co/                 Pokémon        Public API, generally no key
                                                                      species,       required; follow service
                                                                      moves, items   guidance and cache responses.
                                                                      and game data  

                 49 REST          https://restcountries.com/          Country names, Public API, generally no key
                    Countries                                         currencies,    required; availability and
                                                                      flags,         rate limits are not
                                                                      languages and  guaranteed.
                                                                      metadata       

                 50 Nager.Date    https://date.nager.at/              Public         Public API, generally no key
                                                                      holidays by    required; observe fair-use
                                                                      country and    guidance.
                                                                      year           
  ----------------------------------------------------------------------------------------------------------------

------------------------------------------------------------------------

## Recommended first integrations

For an agent-resource marketplace, these are practical starting points
because they cover high-demand capabilities:

1.  Gemini API --- general-purpose model inference.
2.  GroqCloud --- low-latency inference.
3.  Tavily --- web search for agents.
4.  GitHub API --- developer and repository intelligence.
5.  CoinGecko --- crypto market data.
6.  DexScreener --- DEX market data.
7.  Alchemy --- EVM blockchain access.
8.  Helius --- Solana data.
9.  GoPlus --- token and contract security signals.
10. DeFiLlama --- DeFi protocol analytics.
11. Open-Meteo --- weather data.
12. OCR.space --- document/image text extraction.

## Marketplace implementation checklist

For every integration, store a provider record with fields such as:

-   `provider_id`
-   `provider_name`
-   `category`
-   `base_url`
-   `documentation_url`
-   `authentication_type`
-   `credential_secret_reference`
-   `free_tier_description`
-   `rate_limit`
-   `commercial_use_status`
-   `redistribution_status`
-   `attribution_required`
-   `supported_operations`
-   `health_status`
-   `last_verified_at`

For each API operation/listing, define:

-   A clear name and description.
-   Input and output JSON schemas.
-   Authentication and required scopes.
-   Timeout and retry policy.
-   Rate limits and quota accounting.
-   Error codes and fallback behavior.
-   Provider cost and marketplace price as separate fields.
-   Usage metering and audit logs.

## Important commercial and security warning

A free developer tier is not the same as permission to offer that
provider's API as a paid third-party marketplace product. Before
allowing a seller or platform operator to resell, proxy, bundle, cache,
or redistribute a provider's API, review its current terms and obtain
permission where required.

Never claim that all 50 integrations are unlimited, production-ready, or
commercially redistributable. The provider's official documentation and
current contract take precedence over this shortlist.

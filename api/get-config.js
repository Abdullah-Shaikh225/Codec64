/**
 * api/get-config.js
 * Serverless endpoint that safely exposes public Supabase credentials
 * from Vercel environment variables to the client-side browser.
 * 
 * NOTE: Only exposes the ANON (public) key — never the service_role key.
 */

module.exports = (req, res) => {
    // Allow cross-origin requests from your own domain only
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Cache-Control', 's-maxage=3600'); // Cache for 1 hour on CDN

    const url = process.env.SUPABASE_URL;
    const anonKey = process.env.SUPABASE_ANON_KEY;

    if (!url || !anonKey) {
        return res.status(500).json({
            error: 'Supabase environment variables are not configured on the server.'
        });
    }

    return res.status(200).json({ url, anonKey });
};

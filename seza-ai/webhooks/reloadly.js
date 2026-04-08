
module.exports = {
     webhookHandler: async (req, res) => {
    const event = JSON.stringify(req.rawBody);
    switch (event.type) {
        case "airtime_transaction_successful":
            const AirtimeObject = event.data.object;

            const handleSuccessfulAirtime = (AirtimeObject) => {
                if (AirtimeObject.status === "SUCCESSFUL") {
                    updateTransaction()
                }
                if (AirtimeObject.status !== "SUCCESSFUL") {
                    console.log(AirtimeObject)
                    console.log("Airtime transaction was successful.");
                }
            };

            handleSuccessfulAirtime(AirtimeObject);
            break;

        default:
            console.log(`Unhandled event type: ${event.type}`);
            break;
    }

    res.json({ received: true });
}
}
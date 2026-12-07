// The client as Modelhum Experimental, run from the source. A release names its flavor with Bun's
// --define. From the source, the flavor is the environment's MODELHUM_FLAVOR, which a hook or a
// service that the client writes does not have. So the client writes this file into them
// (selfCommand in notices.ts), and the program word tells the flavors' hooks apart.
process.env.MODELHUM_FLAVOR = "experimental";
await import("./modelhum.ts");
